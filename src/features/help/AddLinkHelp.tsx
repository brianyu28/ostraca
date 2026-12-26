import { Button } from '@mantine/core';
import { IconCopy } from '@tabler/icons-react';
import { toast } from '@/store/toastStore';
import { ADD_LINK_PARTS } from './helpContent';
import styles from './HelpPage.module.scss';

/** Adding places by link: setting up an iPhone shortcut for Google Maps, and the link's format. */
export function AddLinkHelp() {
  // This copy of the app, wherever it is hosted.
  const address = `${window.location.origin}${window.location.pathname}#/add?url=`;
  return (
    <>
      <p className={styles.intro}>
        An add link opens a new record with a place filled in, for you to check and add. An iPhone
        shortcut can make one from the Share button in Google Maps.
      </p>
      <h3>Set up the shortcut</h3>
      <ol className={styles.list}>
        <li>
          In Safari, open Ostraca and your file. If you use the installed app, keep the file in
          Dropbox and connect Dropbox in Safari too: Safari can’t see the app’s files.
        </li>
        <li>
          In the Shortcuts app, create a shortcut named “Add to Ostraca”. In its details, turn on{' '}
          <b>Show in Share Sheet</b>, and have it receive only <b>URLs</b>.
        </li>
        <li>
          Add the action <b>Expand URL</b>, for the <b>Shortcut Input</b>.
        </li>
        <li>
          Add <b>URL Encode</b>, for the <b>Expanded URL</b>.
        </li>
        <li>
          Add <b>Open URLs</b>. Paste this address, then insert the <b>URL Encoded Text</b> variable
          right after it, with no space:
          <div className={styles.address}>
            <code>{address}</code>
            <Button
              size="compact-xs"
              variant="default"
              leftSection={<IconCopy size={12} />}
              onClick={() => {
                navigator.clipboard.writeText(address).then(
                  () => toast('Copied the address.'),
                  () => toast('Couldn’t copy. Select the address instead.', { kind: 'error' }),
                );
              }}
            >
              Copy
            </Button>
          </div>
        </li>
      </ol>
      <p className={styles.intro}>
        Then, in Google Maps, share a place and choose Add to Ostraca. The city and country fill in
        for addresses in the US and Canada; elsewhere, type them or have the shortcut add them to
        the link.
      </p>
      <h3>Where a place goes</h3>
      <ul className={styles.list}>
        <li>
          Ostraca suggests the collection you last added a place to. To choose it in the shortcut
          instead, name it in the address, like <code>#/add?collection=Restaurants&amp;url=</code>.
          With several shortcuts, each can add to its own collection.
        </li>
        <li>
          The name becomes the title, and today goes in the first date field. The rest goes in the
          first location field, or else in text fields named Address, City, State, Region or
          Country.
        </li>
      </ul>
      <h3>Link format</h3>
      <p className={styles.intro}>
        Start with <code>#/add?</code> and join the parts with <code>&amp;</code>, each value URL
        encoded. All are optional.
      </p>
      <table className={styles.table}>
        <tbody>
          {ADD_LINK_PARTS.map(([part, meaning]) => (
            <tr key={part}>
              <th>
                <code>{part}</code>
              </th>
              <td>{meaning}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
