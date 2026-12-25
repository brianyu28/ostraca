/** Creating collections from a template plan (or a copied schema): one undo step. */
import type { Draft } from 'immer';
import { fieldType } from '../fields/registry';
import { getRecord, type DocModel } from '../model';
import type { FilterGroup, Id, SelectOption, View } from '../schema/types';
import type { PlanCollection, PlanField, TemplatePlan } from '../templates/plan';
import type { TemplateView } from '../templates/model';
import { repairView } from '../views/repair';
import { createCollection } from './collections';
import { CommandError, defineCommand, required, type CommandContext } from './define';
import {
  changeFieldType,
  createField,
  createLinkField,
  reorderFields,
  updateField,
} from './fields';
import { checkFieldName, snapshot, uniqueFieldName } from './helpers';
import { checkExpression, type FormulaField } from '../formulas/compile';
import { toStored } from '../formulas/expression';
import { createView, setViewFields, updateView } from './views';

type DraftDoc = Draft<DocModel>;

/** Option names in a filter's values become the created field's option ids. */
function mapFilter(
  group: FilterGroup,
  ids: ReadonlyMap<string, Id>,
  draft: DraftDoc,
): FilterGroup | undefined {
  const items: FilterGroup['items'] = [];
  for (const item of group.items) {
    if ('items' in item) {
      const nested = mapFilter(item, ids, draft);
      if (nested) items.push(nested);
      continue;
    }
    const fieldId = ids.get(item.fieldId);
    const field = fieldId ? draft.fields[fieldId] : undefined;
    if (!field) continue;
    let value = item.value;
    if ((field.type === 'singleSelect' || field.type === 'multiSelect') && Array.isArray(value)) {
      const options: readonly SelectOption[] = field.config.options;
      value = (value as string[])
        .map((v) => options.find((o) => o.id === v || o.name === v)?.id)
        .filter((v): v is string => v !== undefined);
    }
    // Records of the copied collection itself aren't in the copy.
    if (field.type === 'link' && Array.isArray(value)) {
      const target = field.config.targetCollectionId;
      value = (value as string[]).filter((id) => getRecord(draft, target, id));
      if (value.length === 0) continue;
    }
    items.push({ ...item, fieldId: field.id, ...(value === undefined ? {} : { value }) });
  }
  return items.length ? { ...group, items } : undefined;
}

function viewChanges(
  spec: TemplateView,
  ids: ReadonlyMap<string, Id>,
  draft: DraftDoc,
): Partial<View> {
  const changes: Partial<View> = {};
  const sorts = (spec.sorts ?? [])
    .map((s) => ({ fieldId: ids.get(s.field) ?? '', dir: s.dir }))
    .filter((s) => s.fieldId);
  if (sorts.length) changes.sorts = sorts;
  const filter = spec.filter ? mapFilter(spec.filter, ids, draft) : undefined;
  if (filter) changes.filter = filter;
  const groupField = spec.group ? ids.get(spec.group.field) : undefined;
  if (spec.group && groupField)
    changes.group = {
      fieldId: groupField,
      dir: spec.group.dir,
      ...(spec.group.dateBucket ? { dateBucket: spec.group.dateBucket } : {}),
      ...(spec.group.part ? { part: spec.group.part } : {}),
      ...(spec.group.hideEmpty ? { hideEmpty: true } : {}),
    };
  const summaries: NonNullable<View['summaries']> = {};
  for (const [key, summary] of Object.entries(spec.summaries ?? {})) {
    const id = ids.get(key);
    if (id) summaries[id] = summary;
  }
  if (Object.keys(summaries).length) changes.summaries = summaries;
  const cards = (keys: string[] | undefined) =>
    (keys ?? []).map((k) => ids.get(k)).filter((id): id is Id => id !== undefined);
  const boardField = spec.board ? ids.get(spec.board.field) : undefined;
  if (spec.layout === 'board' && spec.board && boardField) {
    const cardFields = cards(spec.board.cardFields);
    changes.board = {
      groupFieldId: boardField,
      ...(cardFields.length ? { cardFields } : {}),
      ...(spec.board.hideEmpty ? { hideEmpty: true } : {}),
    };
  }
  const dateField = spec.calendar ? ids.get(spec.calendar.field) : undefined;
  if (spec.layout === 'calendar' && spec.calendar && dateField) {
    const cardFields = cards(spec.calendar.cardFields);
    const end = spec.calendar.end ? ids.get(spec.calendar.end) : undefined;
    const color = spec.calendar.color ? ids.get(spec.calendar.color) : undefined;
    changes.calendar = {
      dateFieldId: dateField,
      ...(end ? { endFieldId: end } : {}),
      ...(color ? { colorFieldId: color } : {}),
      ...(cardFields.length ? { cardFields } : {}),
    };
  }
  return changes;
}

/** A starter view's layout, falling back to a table when its field was removed in the preview. */
function layoutOf(
  spec: TemplateView,
  ids: ReadonlyMap<string, Id>,
): 'table' | 'board' | 'calendar' {
  if (spec.layout === 'board' && spec.board && ids.has(spec.board.field)) return 'board';
  if (spec.layout === 'calendar' && spec.calendar && ids.has(spec.calendar.field))
    return 'calendar';
  return 'table';
}

/**
 * Builds a plan: each collection with its fields, then the links between them (and to existing
 * collections), then the starter views. Returns the created collections' ids by plan ref.
 */
export const createFromTemplate = defineCommand<{ plan: TemplatePlan }, Record<string, Id>>({
  label: 'Add collection',
  run(draft, { plan }, ctx) {
    if (plan.collections.length === 0) throw new CommandError('Nothing to create.');
    const refs: Record<string, Id> = {};
    const keys = new Map<string, Map<string, Id>>();

    for (const c of plan.collections) {
      const id = createCollection.run(
        draft,
        {
          name: c.name,
          ...(c.icon ? { icon: c.icon } : {}),
          ...(c.color ? { color: c.color } : {}),
        },
        ctx,
      );
      refs[c.ref] = id;
      const collection = required(draft.collections[id], 'Collection');
      if (c.template) collection.template = { ...c.template };
      const ids = new Map<string, Id>();
      keys.set(c.ref, ids);
      const primary = c.fields.find((f) => f.key === c.primary);
      const primaryField = required(draft.fields[collection.primaryFieldId], 'Field');
      if (primary?.name.trim())
        primaryField.name = checkFieldName(draft, id, primary.name, primaryField.id);
      ids.set(c.primary, primaryField.id);
      for (const f of c.fields) {
        if (f.key === c.primary || f.type === 'link' || f.type === 'formula') continue;
        const config =
          f.config === undefined
            ? undefined
            : fieldType(f.type).normalizeConfig(f.config, {
                settings: draft.settings,
                newId: ctx.newId,
              });
        const fieldId = createField.run(
          draft,
          {
            collectionId: id,
            name: f.name,
            type: f.type,
            ...(config !== undefined && typeof config !== 'string' ? { config } : {}),
          },
          ctx,
        );
        ids.set(f.key, fieldId);
      }
    }

    // Links, once every collection exists. A field pair is created from one side only.
    for (const c of plan.collections) {
      const collectionId = refs[c.ref] ?? '';
      for (const f of c.fields) {
        if (f.type !== 'link' || !f.link || f.link.target.kind === 'skip') continue;
        const target =
          f.link.target.kind === 'existing' ? f.link.target.collectionId : refs[f.link.target.ref];
        if (!target || !draft.collections[target]) continue;
        const symmetric = f.link.symmetric === true && target === collectionId;
        const backlink = !symmetric && f.link.backlink !== undefined;
        const { fieldId, inverseFieldId } = createLinkField.run(
          draft,
          {
            collectionId,
            name: f.name,
            targetCollectionId: target,
            multiple: f.link.multiple,
            ...(symmetric ? { symmetric: true } : {}),
            ...(backlink && f.link.backlink
              ? {
                  inverseName: uniqueFieldName(draft, target, f.link.backlink.name),
                  inverseMultiple: f.link.backlink.multiple !== false,
                }
              : { backlink: false }),
          },
          ctx,
        );
        keys.get(c.ref)?.set(f.key, fieldId);
        const pairKey = f.link.backlink?.key;
        if (pairKey && inverseFieldId && target === collectionId)
          keys.get(c.ref)?.set(pairKey, inverseFieldId);
      }
    }

    // Formulas, once every field they can name (backlinks included) exists: the ones that use
    // other formulas wait for those. One that never checks (a field it uses was removed in the
    // preview) is left out.
    for (const c of plan.collections) {
      let waiting = c.fields.filter((f) => f.type === 'formula');
      for (let count = -1; count !== waiting.length;) {
        count = waiting.length;
        waiting = waiting.filter((f) => !addFormula(draft, c, f, refs[c.ref] ?? '', keys, ctx));
      }
      for (const f of c.fields) {
        const id = keys.get(c.ref)?.get(f.key);
        if (!id || !(f.description || f.required)) continue;
        const changes = { description: f.description, required: f.required };
        updateField.run(draft, { id, changes }, ctx);
      }
    }

    // Fields in the plan's order (links were created last), then backlinks other collections added.
    for (const c of plan.collections) {
      const collectionId = refs[c.ref] ?? '';
      const ids = keys.get(c.ref);
      if (!ids) continue;
      const planned = c.fields
        .map((f) => ids.get(f.key))
        .filter((id): id is Id => id !== undefined);
      const rest = Object.values(draft.fields)
        .filter((f) => f.collectionId === collectionId && !planned.includes(f.id))
        .sort((a, b) => a.order - b.order)
        .map((f) => f.id);
      reorderFields.run(draft, { collectionId, ids: [...planned, ...rest] }, ctx);
    }
    for (const c of plan.collections)
      createViews(draft, c, refs[c.ref] ?? '', keys.get(c.ref), ctx);
    return refs;
  },
});

/** Adds a planned formula field (or makes the title one), or returns false if it doesn't check. */
function addFormula(
  draft: DraftDoc,
  c: PlanCollection,
  f: PlanField,
  collectionId: Id,
  keys: ReadonlyMap<string, Map<string, Id>>,
  ctx: CommandContext,
): boolean {
  const ids = keys.get(c.ref);
  const display = typeof f.config?.expression === 'string' ? f.config.expression : '';
  const collectionFields = Object.values(draft.fields).filter(
    (x) => x.collectionId === collectionId,
  );
  const expression = toStored(display, collectionFields);
  const titleId = f.key === c.primary ? ids?.get(f.key) : undefined;
  const probe: FormulaField = {
    id: titleId ?? 'fld_templateprobe',
    collectionId,
    name: f.name,
    order: 0,
    type: 'formula',
    config: { expression },
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
  if (!checkExpression(snapshot(draft.fields), probe, expression).ok) return false;
  const config = { ...f.config, expression };
  if (titleId) changeFieldType.run(draft, { id: titleId, type: 'formula', config }, ctx);
  else {
    const input = { collectionId, name: f.name, type: 'formula' as const, config };
    ids?.set(f.key, createField.run(draft, input, ctx));
  }
  return true;
}

function createViews(
  draft: DraftDoc,
  c: PlanCollection,
  collectionId: Id,
  ids: ReadonlyMap<string, Id> | undefined,
  ctx: CommandContext,
) {
  if (!ids) return;
  const specs = c.views.length ? c.views : [{ name: 'All' }];
  // The collection's own default view becomes the first starter view.
  const defaultView = Object.values(draft.views).find((v) => v.collectionId === collectionId);
  specs.forEach((spec, i) => {
    const viewId =
      i === 0 && defaultView
        ? defaultView.id
        : createView.run(
            draft,
            { collectionId, name: spec.name, layout: layoutOf(spec, ids) },
            ctx,
          );
    const hidden = new Set((spec.hidden ?? []).map((k) => ids.get(k)).filter(Boolean));
    const columns = (spec.columns ?? []).flatMap(({ field, ...column }) => {
      const fieldId = ids.get(field);
      return fieldId ? [{ fieldId, ...column }] : [];
    });
    const rest = Object.values(draft.fields)
      .filter((f) => f.collectionId === collectionId && !columns.some((c) => c.fieldId === f.id))
      .sort((a, b) => a.order - b.order)
      .map(({ id }) => (hidden.has(id) ? { fieldId: id, hidden: true as const } : { fieldId: id }));
    setViewFields.run(draft, { id: viewId, fields: [...columns, ...rest] }, ctx);
    const changes = viewChanges(spec, ids, draft);
    // Settings repair would drop (e.g. on a removed field) are left out rather than rejected.
    const view = required(draft.views[viewId], 'View');
    const repaired = repairView({ ...view, ...changes }, draft.fields);
    const keep: Partial<View> = {};
    for (const key of ['sorts', 'filter', 'group', 'summaries', 'board', 'calendar'] as const)
      if (repaired[key] !== undefined && changes[key] !== undefined)
        Object.assign(keep, { [key]: repaired[key] });
    updateView.run(draft, { id: viewId, changes: { name: spec.name, ...keep } }, ctx);
  });
}
