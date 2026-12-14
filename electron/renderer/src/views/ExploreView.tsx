import { useEffect, useState } from 'react';
import { APP_SHELL_CLASS, AppHeader } from '../components/AppHeader';
import type { NavTarget } from '../components/AppNav';
import { Commitments } from '../components/Today';
import { ReadingList } from '../components/ReadingList';
import { readFilters } from '../components/SearchFilters';
import type { SearchSeed } from '../components/SearchPalette';
import { Icon } from '../components/icons';
import { api } from '../ipc/client';
import { requestNavigation } from '../lib/deep-link';
import type { SearchFacets } from '../../../shared/search';

type Search = (seed: SearchSeed) => void;
type Person = { id: string; displayName: string };
const presets: { label: string; description: string; facets: SearchFacets }[] = [
  {
    label: 'My open actions',
    description: 'Meetings with work assigned to you',
    facets: { actions: 'mine' },
  },
  {
    label: 'Speaker review',
    description: 'Recordings waiting for speaker names',
    facets: { status: 'awaiting_user' },
  },
  {
    label: 'Capture warnings',
    description: 'Recordings with a recovery warning',
    facets: { warning: true },
  },
  {
    label: 'Imported audio',
    description: 'Files brought in from another recorder',
    facets: { source: 'import' },
  },
];

function Collections({ search }: { search: Search }) {
  const [saved, setSaved] = useState(readFilters);
  useEffect(() => {
    const refresh = () => setSaved(readFilters());
    window.addEventListener('mn:collections', refresh);
    return () => window.removeEventListener('mn:collections', refresh);
  }, []);
  return (
    <>
      <header className="desk-title">
        <div>
          <h2>Smart collections</h2>
          <p className="mn-help">Saved searches update automatically as your library changes.</p>
        </div>
        <button className="btn-primary" onClick={() => search({ configure: true })}>
          New collection
        </button>
      </header>
      <h3>Made for you</h3>
      {presets.map((p) => (
        <button
          key={p.label}
          className="collection-row"
          onClick={() => search({ facets: p.facets })}
        >
          <Icon name="collections" />
          <span>
            {p.label}
            <small>{p.description}</small>
          </span>
          <Icon name="chevron-right" />
        </button>
      ))}
      <h3>Saved on this Mac</h3>
      {!saved.length && (
        <p className="mn-help">
          Choose New collection, enter a topic or project name, then add filters such as speaker or
          date. Give the collection a name and save it.
        </p>
      )}
      {saved.map((f) => (
        <div key={f.id} className="flex items-center gap-4">
          <button className="collection-row" onClick={() => search({ ...f, savedId: f.id })}>
            <Icon name="search" />
            <span>
              {f.name}
              <small>
                {[
                  f.query,
                  ...Object.keys(f.facets).map((key) => (key === 'speakerId' ? 'speaker' : key)),
                ]
                  .filter(Boolean)
                  .join(' · ') || 'All meetings'}
              </small>
            </span>
          </button>
          <button
            className="mn-link"
            aria-label={'Edit ' + f.name}
            onClick={() => search({ ...f, savedId: f.id, configure: true })}
          >
            Edit
          </button>
        </div>
      ))}
    </>
  );
}

// Preserve this window’s return location without writing names to disk.
let lastPerson = { query:'', id:'' };
function People({ search }: { search: Search }) {
  const [people, setPeople] = useState<Person[]>();
  const [query, setQuery] = useState(lastPerson.query);
  const [id, setId] = useState(lastPerson.id);
  useEffect(() => { lastPerson = {query,id}; }, [query,id]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    void api.speakers
      .list()
      .then((rows) => {
        if (live) setPeople([...rows].sort((a, b) => a.displayName.localeCompare(b.displayName)));
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, []);
  const matches = people?.filter((p) =>
    p.displayName.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const person = matches?.find((p) => p.id === id) ?? matches?.[0];
  return (
    <>
      <header className="desk-title">
        <div>
          <h2>People</h2>
          <p className="mn-help">
            Meetings and decisions with each speaker, plus actions assigned to them.
          </p>
        </div>
        <button
          className="btn-secondary"
          onClick={() => requestNavigation({ kind: 'settings', section: 'Organization' })}
        >
          Manage speakers
        </button>
      </header>
      {error ? (
        <p role="alert">Could not load speakers.</p>
      ) : !people ? (
        <p role="status">Loading speakers…</p>
      ) : !people.length ? (
        <p>Link a voice to a speaker in a meeting to start building your directory.</p>
      ) : (
        <div className="people-grid">
          <div>
            <input
              className="input mb-3"
              type="search"
              aria-label="Find a person"
              placeholder="Find a person…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <nav aria-label="Speakers">
              {matches?.map((p) => (
                <button key={p.id} onClick={() => setId(p.id)} aria-pressed={p === person}>
                  <span aria-hidden="true">
                    {p.displayName
                      .trim()
                      .split(/\s+/)
                      .slice(0, 2)
                      .map((w) => w[0])
                      .join('')
                      .toUpperCase()}
                  </span>
                  {p.displayName}
                </button>
              ))}
            </nav>
            {!matches?.length && <p role="status">No matching names.</p>}
          </div>
          {person && (
            <section key={person.id}>
              <div className="flex items-center gap-3 justify-between">
                <h3>{person.displayName}</h3>
                <button
                  className="btn-secondary shrink-0"
                  onClick={() => search({ facets: { speakerId: person.id } })}
                >
                  Search or ask
                </button>
              </div>
              <Commitments kind="person" speakerId={person.id} />
              <ReadingList
                groupId={null}
                speakerId={person.id}
                showReview={false}
                onClose={() => {}}
              />
            </section>
          )}
        </div>
      )}
    </>
  );
}

export function ExploreView({
  kind,
  onNav,
  onSearch,
}: {
  kind: 'people' | 'collections';
  onNav: (target: NavTarget) => void;
  onSearch: Search;
}) {
  return (
    <div className={APP_SHELL_CLASS}>
      <AppHeader active={kind} onNav={onNav} className="mb-3" />
      <main className="desk" key={kind}>
        {kind === 'people' ? <People search={onSearch} /> : <Collections search={onSearch} />}
      </main>
    </div>
  );
}
