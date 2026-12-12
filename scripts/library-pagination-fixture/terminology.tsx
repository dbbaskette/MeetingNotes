import React, { useState } from 'react';
import { findManualTerms } from '../../electron/shared/terminology-matcher';
import { createRoot } from 'react-dom/client';
import '../../electron/renderer/src/index.css';
import type {
  TermCommitInput,
  TermInput,
  TermPreviewInput,
  TermReview,
  TermRule,
} from '../../electron/shared/terminology';
const original = {
  transcript: [
    'We discussed Salsa compliance for the next release.',
    'Can we review the Salsa requirements with engineering?',
  ],
  summary: ['The team agreed to include Salsa in the security review.'],
};
let documents = structuredClone(original);
function matches(input: TermPreviewInput) {
  const source = input.source;
  if (!source) return [];
  return (['transcript', 'summary'] as const).flatMap((artifact) =>
    findManualTerms(documents[artifact], { ...input, source }).map((m) => ({
      ...m,
      artifact,
      key: artifact + '/' + m.unit,
    })),
  );
}
const fixture = {
  commits: [] as TermCommitInput[],
  remembers: [] as TermInput[],
  undos: [] as unknown[],
  reloads: 0,
  fail: false,
  rules: [] as TermRule[],
};
let review: TermReview = {
  revision: 'a'.repeat(64),
  matches: [],
  history: [],
  stale: false,
  previousCorrections: false,
};
Object.assign(window, {
  fixture,
  api: {
    terminology: {
      preview: async (input: TermPreviewInput) => {
        if (input.artifact !== 'meeting') throw new Error('Single-artifact request');
        return structuredClone({
          ...review,
          matches: matches(input),
        });
      },
      commit: async (input: TermCommitInput) => {
        if (fixture.fail) throw new Error('Text changed. Preview again.');
        fixture.commits.push(input);
        const changes = matches(input).filter((m) => input.keys.includes(m.key));
        for (const m of changes) {
          const text = documents[m.artifact][m.unit]!;
          documents[m.artifact][m.unit] =
            text.slice(0, m.start) + m.after + text.slice(m.start + m.before.length);
        }
        review = {
          ...review,
          matches: [],
          history: changes.map((m, i) => ({
            ...m,
            id: `${m.artifact}/h${i}`,
            batchId: 'one-correction',
            undone: false,
          })),
        };
        return structuredClone(review);
      },
      undo: async (input: unknown) => {
        fixture.undos.push(input);
        documents = structuredClone(original);
        review = { ...review, matches: [], history: [] };
        return structuredClone(review);
      },
      offers: async () => true,
      list: async () => fixture.rules,
      save: async (input: TermInput) => {
        fixture.remembers.push(input);
        fixture.rules.push({ ...input, id: 'rule', revision: 1 });
      },
    },
  },
});
const { TerminologyPanel } = await import('../../electron/renderer/src/components/Terminology');
function Fixture(): React.JSX.Element {
  const [disabled, setDisabled] = useState(false);
  return (
    <main className="mx-auto max-w-3xl p-6">
      <h1 className="text-xl mb-4">Meeting terminology</h1>
      <label>
        <input
          type="checkbox"
          aria-label="Unsaved summary edits"
          checked={disabled}
          onChange={(e) => setDisabled(e.target.checked)}
        />{' '}
        Unsaved summary edits
      </label>
      <TerminologyPanel
        meetingId="m"
        artifact="meeting"
        version="synthetic document revision"
        groupId="engineering"
        groupName="Engineering"
        disabled={disabled}
        onReload={async () => {
          fixture.reloads++;
        }}
      />
    </main>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
