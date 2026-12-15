import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import type { DocumentSuggestion } from "@concord/contracts";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import {
  pagePad,
  pageTitle,
  sessionOptions,
  useDocumentTitle,
} from "@/lib/page-primitives";

export default function SuggestionPage({ revision }: { revision: string }) {
  useDocumentTitle("Suggest a change");
  const session = concord.useGetApiSession(sessionOptions);
  const account = session.data;
  const queryKey = [
    ...concord.getGetApiAccountSuggestionsRevisionQueryKey(revision),
    account?.user.id,
  ];
  const suggestion = concord.useGetApiAccountSuggestionsRevision(revision, {
    query: {
      queryKey,
      enabled: !!account && !account.impersonation,
      gcTime: 0,
      retry: false,
      refetchInterval: ({ state }) => {
        const proposal = state.data?.proposal;
        return proposal?.status === "submitted" ||
          (proposal?.status === "accepted" &&
            proposal.publication !== "published")
          ? 15000
          : false;
      },
    },
  });
  return (
    <main
      className={`mx-auto flex max-w-2xl flex-col gap-5 wrap-anywhere ${pagePad}`}
    >
      <h1 className={pageTitle}>Suggest a change</h1>
      {session.isPending ? null : !account ? (
        <p>
          <Link className="underline" to="/login" target="_blank">
            Sign in
          </Link>{" "}
          in a new tab, then return here to suggest a change.
        </p>
      ) : account.impersonation ? (
        <p>Stop impersonating this user to suggest a change.</p>
      ) : (
        <>
          {suggestion.isError ? (
            <p role="alert">Could not open this public revision.</p>
          ) : null}
          {suggestion.data ? (
            <Editor
              key={`${account.user.id}:${revision}`}
              document={suggestion.data}
              name={account.user.name}
              queryKey={queryKey}
              unavailable={suggestion.isError}
            />
          ) : null}
        </>
      )}
    </main>
  );
}

function Editor({
  document,
  name,
  queryKey,
  unavailable,
}: {
  document: DocumentSuggestion;
  name: string;
  queryKey: readonly unknown[];
  unavailable: boolean;
}) {
  const { revision, proposal, mode, original, lastSubmission } = document;
  const [text, setText] = useState(proposal?.text ?? original);
  const [editing, setEditing] = useState(
    !proposal || proposal.status === "draft",
  );
  const [preview, setPreview] = useState(false);
  const cache = useQueryClient();
  const edit = concord.usePostApiAccountSuggestionsRevision({
    mutation: {
      gcTime: 0,
      onSuccess: async (updated) => {
        await cache.cancelQueries({ queryKey, exact: true });
        cache.setQueryData(queryKey, updated);
        setEditing(updated.proposal?.status === "draft");
        setPreview(false);
        setText(updated.proposal?.text ?? original);
      },
    },
  });
  const version = proposal?.version ?? 0;
  const busy = edit.isPending;
  const disabled = mode === "disabled";
  const labels = {
    draft: "Draft",
    submitted: "Submitted",
    withdrawn: "Withdrawn",
    changes_requested: "Changes requested",
    accepted: "Accepted",
    declined: "Declined",
  };
  const canWithdraw = proposal && proposal.status !== "withdrawn";
  if (unavailable) return null;
  return (
    <>
      <a
        className="self-start underline underline-offset-4"
        href={document.url}
      >
        {document.title}
      </a>
      {proposal ? (
        <p
          role="status"
          key={version}
          className="motion-safe:animate-in motion-safe:fade-in"
        >
          {labels[proposal.status]}{" "}
          {proposal.status === "accepted" ||
          proposal.status === "declined" ||
          proposal.status === "changes_requested"
            ? "· Contribution "
            : ""}
          by {name}
          {proposal.feedback ? (
            <span className="block whitespace-pre-wrap">
              {proposal.feedback}
            </span>
          ) : null}
          {proposal.status === "accepted" ? (
            <span className="block">
              {proposal.publication === "published"
                ? "Published"
                : proposal.publication === "pending"
                  ? "Publication pending"
                  : "Not published"}
            </span>
          ) : null}
        </p>
      ) : null}
      {disabled ? <p>This workspace has disabled suggested edits.</p> : null}
      {!editing || disabled ? (
        proposal ? (
          <p className="whitespace-pre-wrap">{proposal.text}</p>
        ) : null
      ) : preview ? (
        <div className="flex flex-col gap-4 motion-safe:animate-in motion-safe:fade-in">
          <section>
            <h2 className="font-medium">Public revision</h2>
            <p className="whitespace-pre-wrap text-muted-foreground">
              {original}
            </p>
          </section>
          <section>
            <h2 className="font-medium">Proposed text</h2>
            <p className="whitespace-pre-wrap">{text.trim()}</p>
          </section>
          <p className="text-sm">
            {mode === "immediate"
              ? "Anyone can see your suggestion and name immediately."
              : mode === "first-post"
                ? "Once a maintainer accepts your first suggestion, new suggestions appear publicly with your name."
                : "A maintainer must review your suggestion before it appears publicly with your name."}{" "}
            The story stays unchanged.
          </p>
        </div>
      ) : (
        <Field>
          <FieldLabel htmlFor="proposed">Proposed text</FieldLabel>
          <Textarea
            id="proposed"
            rows={8}
            disabled={busy}
            maxLength={20000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <p className="text-sm text-muted-foreground">
            Use plain text. Only you can see your draft.
          </p>
        </Field>
      )}
      {lastSubmission && proposal?.status === "draft" ? (
        <details>
          <summary>
            Last submission{lastSubmission.posted ? " · Public" : ""}
          </summary>
          <p className="whitespace-pre-wrap">{lastSubmission.text}</p>
        </details>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {!disabled &&
          (editing ? (
            preview ? (
              <>
                <Button
                  disabled={busy}
                  onClick={() =>
                    edit.mutate({
                      revision,
                      data: { action: "submit", version, text, mode },
                    })
                  }
                >
                  Submit proposal
                </Button>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => setPreview(false)}
                >
                  Back to editing
                </Button>
              </>
            ) : (
              <>
                <Button
                  disabled={
                    busy || !text.trim() || text.trim() === original.trim()
                  }
                  onClick={() => setPreview(true)}
                >
                  Preview changes
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !text.trim()}
                  onClick={() =>
                    edit.mutate({
                      revision,
                      data: { action: "save", version, text },
                    })
                  }
                >
                  Save draft
                </Button>
              </>
            )
          ) : (
            <Button
              disabled={busy}
              onClick={() => {
                setText(proposal?.text ?? original);
                setEditing(true);
              }}
            >
              Revise
            </Button>
          ))}
        {canWithdraw && !preview ? (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              edit.mutate({ revision, data: { action: "withdraw", version } })
            }
          >
            Withdraw proposal
          </Button>
        ) : null}
      </div>
      {edit.error ? (
        <p role="alert">
          {edit.error.status === 400
            ? "Use plain text without code, markup or secrets."
            : edit.error.status === 429
              ? "Wait a minute before trying again."
              : "Could not save this change. Copy your text, then reload to check the revision and posting rules."}
        </p>
      ) : null}
    </>
  );
}
