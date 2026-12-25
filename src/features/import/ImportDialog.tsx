import { Button, Checkbox, Group, Select, Textarea, TextInput } from '@mantine/core';
import { Modal } from '@/components/Modal/Modal';
import { IconFileUpload } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { toast } from '@/store/toastStore';
import { useLocation } from 'wouter';
import { collectionPath } from '@/app/routes';
import { FieldTypeIcon } from '@/components/FieldTypeIcon/FieldTypeIcon';
import type { ImportColumn } from '@/domain/commands';
import { INVALID } from '@/domain/fields/model';
import { FIELD_TYPE_ORDER, fieldType } from '@/domain/fields/registry';
import { inferType, linkedTitles, readsAsRaw } from '@/domain/import';
import { computeContext } from '@/domain/computed';
import { iterateRecords } from '@/domain/model';
import { recordTitle } from '@/domain/records';
import { LIMITS } from '@/domain/schema/limits';
import type { Field, Id } from '@/domain/schema/types';
import { collectionFields } from '@/domain/views/repair';
import { useParseContext } from '@/hooks/useParseContext';
import { decodeText, parseCsv, restoreFormula } from '@/lib/csv';
import { pluralize } from '@/lib/format';
import { splitList } from '@/lib/list';
import { toastWithUndo, tryDispatch } from '@/store/actions';
import { useDocStore } from '@/store/docStore';
import { describeLoadError } from '@/domain/schema/loadError';
import { io } from '@/persistence/io';
import { CollectionFileImport, type CollectionSource } from './CollectionFileImport';
import { uiStore, useUi } from '@/store/uiStore';
import { columnNames, mappingProblems, type Mapping } from './mappings';
import styles from './ImportDialog.module.scss';

/** Pasting or parsing more than this in the main thread would freeze the tab. */
const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

const NEW_TYPES = FIELD_TYPE_ORDER.filter(
  (t) => !['link', 'formula', 'createdTime', 'modifiedTime'].includes(t),
).map((t) => ({ value: t, label: fieldType(t).label }));

/** CSV import: pick a file or paste, map columns to fields, check the summary, import. */
export function ImportDialog() {
  const target = useUi((s) => s.importing);
  const close = () => {
    uiStore.setState({ importing: null });
  };
  return (
    <Modal opened={target !== null} onClose={close} title="Import CSV or JSON" size="xl">
      {target && <ImportBody collectionId={target.collectionId} onClose={close} />}
    </Modal>
  );
}

function ImportBody({
  collectionId,
  onClose,
}: {
  collectionId: Id | undefined;
  onClose: () => void;
}) {
  const doc = useDocStore((s) => s.doc);
  const index = useDocStore((s) => s.index);
  const parse = useParseContext();
  const [, navigate] = useLocation();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [headers, setHeaders] = useState(true);
  const [mappings, setMappings] = useState<Mapping[] | null>(null);
  const [newName, setNewName] = useState('');
  const [createLinks, setCreateLinks] = useState(true);
  const [fileSource, setFileSource] = useState<CollectionSource | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  /** An Ostraca file (a collection export or a whole document): loaded, upgraded and checked in the worker. */
  const loadOstraca = async (bytes: Uint8Array, name: string) => {
    setLoadError(null);
    try {
      const result = await io.decode(bytes);
      if (!result.ok) {
        setLoadError(describeLoadError(result.error));
        return;
      }
      setFileSource({
        model: result.model,
        name,
        upgradedFrom: result.migrated.length ? result.originalVersion : undefined,
        issues: result.integrityIssues.length,
      });
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  };

  const table = useMemo(() => parseCsv(text).map((row) => row.map(restoreFormula)), [text]);
  const header = headers ? (table[0] ?? []) : [];
  const rows = useMemo(() => (headers ? table.slice(1) : table), [table, headers]);
  const width = Math.max(0, ...table.map((r) => r.length));
  const fields = useMemo(
    () => (doc && collectionId ? collectionFields(doc.fields, collectionId) : []),
    [doc, collectionId],
  );
  const primaryId = collectionId ? doc?.collections[collectionId]?.primaryFieldId : undefined;

  /** Starting mappings: matching field names, else new fields of the inferred type. */
  const initialMappings = (): Mapping[] =>
    columnNames(header, width).map((name, col) => {
      const values = rows.map((r) => r[col] ?? '');
      const match = fields.find((f) => f.name.toLowerCase() === name.toLowerCase());
      if (match)
        return { target: match.id === primaryId ? 'primary' : match.id, name, type: match.type };
      if (col === 0 && !collectionId) return { target: 'primary', name, type: 'text' };
      const defaultCurrency = doc?.settings.defaultCurrency;
      const inferred = inferType(values, { ...parse, defaultCurrency });
      return { target: 'new', name, type: inferred.type, config: inferred.config };
    });

  const loadFile = async (file: File) => {
    if (file.size > MAX_IMPORT_BYTES) {
      toast('That file is too large to import (the limit is 50 MB).', { kind: 'error' });
      return;
    }
    setFileName(file.name);
    if (/\.json$/i.test(file.name)) {
      setText('');
      await loadOstraca(new Uint8Array(await file.arrayBuffer()), file.name);
      return;
    }
    setLoadError(null);
    setText(decodeText(new Uint8Array(await file.arrayBuffer())));
    if (!newName) setNewName(file.name.replace(/\.(csv|tsv|txt)$/i, '').slice(0, LIMITS.name));
    setMappings(null);
  };

  // Dry run: values each column can't read, and link titles that match nothing.
  const problems = useMemo(() => {
    if (!mappings || !doc) return [];
    return mappings.map((m, col) => {
      if (m.target === 'skip') return '';
      const field: Field | undefined =
        m.target === 'new'
          ? ({
              id: 'fld_preview',
              collectionId: '',
              name: m.name,
              order: 0,
              type: m.type,
              config: fieldType(m.type).normalizeConfig(
                m.config ??
                  fieldType(m.type).defaultConfig({ settings: doc.settings, newId: () => 'opt_x' }),
                { settings: doc.settings, newId: () => 'opt_x' },
              ),
              createdAt: '',
              updatedAt: '',
            } as Field)
          : m.target === 'primary'
            ? primaryId
              ? doc.fields[primaryId]
              : undefined
            : doc.fields[m.target];
      if (!field) return '';
      const values = rows.map((r) => r[col] ?? '').filter((v) => v.trim());
      if (field.type === 'singleSelect' || field.type === 'multiSelect') {
        const names = (v: string) => (field.type === 'multiSelect' ? splitList(v) : [v.trim()]);
        const long = values.filter((v) => names(v).some((n) => n.length > LIMITS.optionName));
        return long.length ? `${pluralize(long.length, 'value')} too long for an option` : '';
      }
      if (field.type === 'link') {
        const compute = computeContext(index);
        const target = field.config.targetCollectionId;
        const titles = new Set(
          [...iterateRecords(doc, target)].map((r) => recordTitle(doc, r, compute).toLowerCase()),
        );
        const missing = new Set(
          values
            .filter((v) => !titles.has(v.trim().toLowerCase()))
            .flatMap((v) => linkedTitles(v, field.config.multiple === true))
            .filter((v) => !titles.has(v.toLowerCase())),
        );
        const title = doc.fields[doc.collections[target]?.primaryFieldId ?? ''];
        const creates = createLinks && title?.type !== 'formula';
        return missing.size
          ? `${pluralize(missing.size, 'linked record')} not found${creates ? ' (will be created)' : ''}`
          : '';
      }
      const def = fieldType(field);
      const raw = readsAsRaw(values, field, parse);
      const bad = values.filter(
        (v) => (raw ? def.parseRaw(v, field) : def.parse(v, field, parse)) === INVALID,
      ).length;
      return bad
        ? `${pluralize(bad, 'value')} can’t be read as ${fieldType(field).label.toLowerCase()}`
        : '';
    });
  }, [mappings, doc, index, rows, parse, primaryId, createLinks]);

  if (!doc) return null;

  if (fileSource) {
    return (
      <CollectionFileImport
        source={fileSource}
        onBack={() => {
          setFileSource(null);
          setFileName(null);
        }}
        onClose={onClose}
      />
    );
  }

  const pastedJson = text.trimStart().startsWith('{');

  if (!mappings) {
    return (
      <div className={styles.step}>
        <Group gap="xs">
          <Button component="label" variant="default" leftSection={<IconFileUpload size={14} />}>
            {fileName ?? 'Choose a file'}
            <input
              type="file"
              accept=".csv,.tsv,.txt,.json,text/csv,text/plain,application/json"
              hidden
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                if (file) void loadFile(file);
              }}
            />
          </Button>
          <span className={styles.or}>or paste below</span>
        </Group>
        <Textarea
          autosize
          minRows={6}
          maxRows={14}
          classNames={{ input: styles.paste }}
          placeholder={'Name,Date,Status\nCafe Luna,2024-03-14,Visited'}
          value={text}
          onChange={(e) => {
            setText(e.currentTarget.value);
            setFileName(null);
            setLoadError(null);
          }}
        />
        {loadError && <div className={styles.error}>{loadError}</div>}
        <Checkbox
          label="The first row holds column names"
          checked={headers}
          onChange={(e) => {
            setHeaders(e.currentTarget.checked);
          }}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!pastedJson && rows.length === 0}
            onClick={() => {
              if (pastedJson) void loadOstraca(new TextEncoder().encode(text), 'Pasted JSON');
              else setMappings(initialMappings());
            }}
          >
            {pastedJson ? 'Next' : `Next: ${pluralize(rows.length, 'row')}`}
          </Button>
        </Group>
      </div>
    );
  }

  const set = (col: number, patch: Partial<Mapping>) => {
    setMappings(mappings.map((m, i) => (i === col ? { ...m, ...patch } : m)));
  };
  const targetOptions = [
    {
      value: 'primary',
      label: collectionId ? `${doc.fields[primaryId ?? '']?.name ?? 'Name'} (title)` : 'Title',
    },
    { value: 'new', label: 'New field' },
    ...fields
      .filter((f) => f.id !== primaryId && (fieldType(f).stored || f.type === 'link'))
      .map((f) => ({ value: f.id, label: f.name })),
    { value: 'skip', label: 'Skip' },
  ];
  const hasLinks = mappings.some((m) => doc.fields[m.target]?.type === 'link');
  const blocking = mappingProblems(mappings, collectionId ? fields.map((f) => f.name) : undefined);
  const blocked = blocking.some(Boolean);

  const run = () => {
    const columns: ImportColumn[] = mappings.map((m) => ({
      target:
        m.target === 'skip'
          ? { kind: 'skip' }
          : m.target === 'primary'
            ? { kind: 'primary', ...(collectionId ? {} : { name: m.name }) }
            : m.target === 'new'
              ? { kind: 'new', name: m.name, type: m.type, config: m.config }
              : { kind: 'field', fieldId: m.target },
    }));
    const result = tryDispatch('importRecords', {
      ...(collectionId ? { collectionId } : { newCollection: { name: newName } }),
      columns,
      rows,
      createMissingLinks: createLinks,
      parse,
    });
    if (!result) return;
    const notes = [
      `Imported ${pluralize(result.created.length, 'record')}`,
      result.invalid ? `${pluralize(result.invalid, 'value')} skipped` : '',
      result.linkedCreated ? `${pluralize(result.linkedCreated, 'linked record')} created` : '',
    ].filter(Boolean);
    toastWithUndo(notes.join(' · '));
    onClose();
    navigate(collectionPath(result.collectionId));
  };

  return (
    <div className={styles.step}>
      {!collectionId && (
        <TextInput
          label="New collection"
          value={newName}
          maxLength={LIMITS.name}
          onChange={(e) => {
            setNewName(e.currentTarget.value);
          }}
        />
      )}
      <div className={styles.columns}>
        {mappings.map((m, col) => (
          <div key={col} className={styles.column}>
            <div className={styles.columnHead}>
              <span className={styles.columnName}>
                {header[col] || `Column ${String(col + 1)}`}
              </span>
              <span className={styles.samples}>
                {rows
                  .slice(0, 3)
                  .map((r) => r[col] ?? '')
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
            <div className={styles.columnControls}>
              <Select
                size="xs"
                aria-label="Import into"
                allowDeselect={false}
                data={targetOptions}
                value={m.target}
                onChange={(v) => {
                  if (v) set(col, { target: v });
                }}
              />
              {m.target === 'new' && (
                <>
                  <TextInput
                    size="xs"
                    aria-label="New field name"
                    value={m.name}
                    maxLength={LIMITS.name}
                    onChange={(e) => {
                      set(col, { name: e.currentTarget.value });
                    }}
                  />
                  <Select
                    size="xs"
                    aria-label="Type"
                    allowDeselect={false}
                    data={NEW_TYPES}
                    value={m.type}
                    leftSection={<FieldTypeIcon type={m.type} />}
                    onChange={(v) => {
                      if (v) set(col, { type: v, config: undefined });
                    }}
                  />
                </>
              )}
            </div>
            {blocking[col] ? (
              <div className={styles.blocking}>{blocking[col]}</div>
            ) : (
              problems[col] && <div className={styles.problem}>{problems[col]}</div>
            )}
          </div>
        ))}
      </div>
      {hasLinks && (
        <Checkbox
          label="Create records for linked titles that match nothing"
          checked={createLinks}
          onChange={(e) => {
            setCreateLinks(e.currentTarget.checked);
          }}
        />
      )}
      <Group justify="space-between">
        <Button
          variant="default"
          onClick={() => {
            setMappings(null);
          }}
        >
          Back
        </Button>
        <Button disabled={blocked || (!collectionId && !newName.trim())} onClick={run}>
          Import {pluralize(rows.length, 'record')}
        </Button>
      </Group>
    </div>
  );
}
