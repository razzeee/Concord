import { Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  publicProjectRevisions,
  publicStoryRevisions,
} from "@werkli/database";
import type { visibleComments } from "./discussions.js";

type StoryRevision = typeof publicStoryRevisions.$inferSelect;

export function publicStoryPath(id: string) {
  return `/api/public/stories/${id}`;
}

export function publicStoryRevisionPath(storyId: string, revision: string) {
  return `${publicStoryPath(storyId)}?revision=${revision}`;
}

function page(title: string, style: string, children: ReactNode) {
  return (
    "<!doctype html>" +
    renderToStaticMarkup(
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>{title}</title>
          <style>{`html{color-scheme:light dark}body{max-inline-size:44rem;margin:3rem auto;padding-inline:1rem;overflow-wrap:anywhere}p{white-space:pre-wrap}${style}`}</style>
        </head>
        <body>
          <main>{children}</main>
        </body>
      </html>,
    )
  );
}

function StoryArticle({ row }: { row: StoryRevision }) {
  const doc = row.document;
  const report = `/report/${row.id}`;
  return (
    <article>
      Story · {doc.status}
      <h1>{doc.title}</h1>
      {doc.contributors.map((person, index) => (
        <Fragment key={index}>
          {index > 0 && " "}
          <span>
            {person.avatarUrl && (
              <img width="32" height="32" alt="" src={person.avatarUrl} />
            )}
            {person.name}
          </span>
        </Fragment>
      ))}
      <p>{doc.text}</p>
      {doc.attachments.map((file, index) => {
        const url = `${publicStoryPath(row.storyId)}/${row.id}/attachments/${index}`;
        return (
          <section key={url}>
            <a href={url}>{file.label}</a>
            {file.png ? <img src={url} alt={file.label} /> : <p>{file.text}</p>}
          </section>
        );
      })}
      <details>
        <summary>Report abuse</summary>
        <ul>
          <li>
            <a href={`${report}/contribution`}>Report this revision</a>
          </li>
          <li>
            <a href={`${report}/workspace`}>Report this workspace</a>
          </li>
          {doc.contributors.map((person, index) =>
            doc.contributorIds[index] ? (
              <li key={index}>
                <a href={`${report}/${index}`}>Report account: {person.name}</a>
              </li>
            ) : null,
          )}
        </ul>
      </details>
    </article>
  );
}

export function renderStoryPage(
  row: StoryRevision,
  comparison: StoryRevision | undefined,
  history: Pick<StoryRevision, "id" | "publishedAt">[],
  proposals: { id: string; name: string; text: string }[],
  comments: Awaited<ReturnType<typeof visibleComments>>,
) {
  const url = publicStoryPath(row.storyId);
  const revisionUrl = publicStoryRevisionPath(row.storyId, row.id);
  return page(
    row.document.title,
    "body{font:1.1rem/1.6 system-ui}h1{line-height:1.2}img{display:block;max-inline-size:100%}span{display:inline-flex;align-items:center;gap:.5rem}section{border-block-start:1px solid GrayText;padding-block:1rem}",
    <>
      {comparison && (
        <>
          <h2>Compared with</h2>
          <StoryArticle row={comparison} />
          <hr />
          <h2>Selected revision</h2>
        </>
      )}
      <StoryArticle row={row} />
      <p>
        <a href={`/suggest/${row.id}`}>Suggest a change</a>
      </p>
      {proposals.length > 0 && (
        <>
          <h2>Suggested changes</h2>
          {proposals.map((proposal) => (
            <section key={proposal.id} id={`proposal-${proposal.id}`}>
              Submitted by {proposal.name} ·{" "}
              <a href={`${revisionUrl}#proposal-${proposal.id}`}>
                Link to proposal
              </a>
              <p>{proposal.text}</p>
            </section>
          ))}
        </>
      )}
      <nav>
        <h2>Public revisions</h2>
        <a href={url}>Latest revision</a>
        <ul>
          {history.map(({ id, publishedAt }, i) => {
            const label = `Revision ${history.length - i} · ${publishedAt.toISOString().slice(0, 10)}`;
            return (
              <li key={id}>
                {id === row.id ? (
                  <strong>{label}</strong>
                ) : (
                  <>
                    <a href={publicStoryRevisionPath(row.storyId, id)}>
                      {label}
                    </a>{" "}
                    · <a href={`${revisionUrl}&compare=${id}`}>Compare</a>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </nav>
      <section>
        <h2>Discussion</h2>
        {comments.map((c) => (
          <article key={c.id} id={`comment-${c.id}`}>
            <strong>{c.author}</strong> ·{" "}
            <a href={`${url}#comment-${c.id}`}>{c.createdAt.slice(0, 10)}</a>
            {c.replyTo && (
              <>
                {" "}
                · <a href={`#comment-${c.replyTo}`}>In reply to</a>
              </>
            )}
            <p>{c.text}</p>
            {c.remoteRevision && (
              <a href={`/report/${c.remoteRevision}/${c.id}`}>Report reply</a>
            )}
          </article>
        ))}
        <a href={`/discussion/${row.storyId}`}>Join discussion</a>
      </section>
    </>,
  );
}

export function renderProjectPage(
  row: typeof publicProjectRevisions.$inferSelect,
) {
  const sections = [
    ["initiative", "Roadmap"],
    ["feature", "Features"],
    ["requirement", "Requirements"],
    ["decision", "Decisions"],
  ] as const;
  return page(
    "Project progress",
    "body{font:1.05rem/1.6 system-ui}h1,h2,h3{line-height:1.2}h3{margin-block-end:.25rem}span{font-size:.9rem;text-transform:capitalize}section{border-block-start:1px solid GrayText;margin-block-start:2rem}",
    <>
      <h1>Project progress</h1>
      {row.delivery && (
        <p>
          Delivery: <strong>{row.delivery}</strong>
        </p>
      )}
      {sections.map(([type, heading]) => {
        const documents = row.documents.filter((doc) => doc.type === type);
        if (!documents.length) return null;
        return (
          <section key={type}>
            <h2>{heading}</h2>
            {documents.map((doc, index) => (
              <article key={index}>
                <h3>{doc.title}</h3>
                <span>{doc.status}</span>
                <p>{doc.text}</p>
                {doc.relationships.map((edge, i) => (
                  <p key={i}>
                    {edge.type.replaceAll("-", " ")}: {edge.title}
                  </p>
                ))}
              </article>
            ))}
          </section>
        );
      })}
      <section>
        <h2>Public activity</h2>
        <p>
          <time>{row.publishedAt.toISOString().slice(0, 10)}</time> · Project
          progress published
        </p>
      </section>
    </>,
  );
}
