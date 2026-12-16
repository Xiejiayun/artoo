import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowUpRight, Search } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useApi } from "../app/ApiContext.js";
import { queryKeys } from "../app/queryKeys.js";
import { usePollMs } from "../app/RealtimeContext.js";
import { Badge, Button, Icon, Input, Modal } from "../ui/index.js";
import { ActionError } from "./ActionError.js";
import "./message-search.css";

export function MessageSearch({
  roomId,
  threadRootId,
  onClose,
}: {
  roomId: string;
  threadRootId?: string;
  onClose: () => void;
}): React.ReactNode {
  const api = useApi();
  const [draft, setDraft] = useState("");
  const [term, setTerm] = useState("");
  const composing = useRef(false);
  const results = useInfiniteQuery({
    queryKey: queryKeys.messageSearch(roomId, term, threadRootId),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const page = await api.listMessages(roomId, {
        q: term,
        limit: 50,
        ...(threadRootId ? { thread_root_id: threadRootId } : {}),
        ...(pageParam ? { before: pageParam } : {}),
      });
      if (page.has_more && (!page.next_before || page.next_before === pageParam || !page.messages.length))
        throw new Error("Search pagination did not advance. Refresh the search.");
      return page;
    },
    enabled: !!term,
    getNextPageParam: (page) => (page.has_more ? (page.next_before ?? undefined) : undefined),
    gcTime: 0,
    refetchInterval: usePollMs(15000),
  });
  const ids = new Set<string>();
  const messages = (results.data?.pages ?? [])
    .flatMap((page) => [...page.messages].reverse())
    .map((message) => api.messageForDisplay(message))
    .filter((message) => {
      if (message.payload.moderation === "removed" || ids.has(message.id)) return false;
      ids.add(message.id);
      return true;
    });
  return (
    <Modal open title={threadRootId ? "Search replies" : "Search messages"} onClose={onClose}>
      <div className="message-search u-stack">
        <form
          className="message-search__form u-stack-sm"
          onSubmit={(event) => {
            event.preventDefault();
            if (!draft.trim() || composing.current) return;
            if (term === draft.trim()) void results.refetch();
            else setTerm(draft.trim());
          }}
        >
          <div className="message-search__bar">
            <Input
              label="Search message text"
              placeholder="Enter literal text to match…"
              value={draft}
              maxLength={200}
              onChange={(event) => setDraft(event.target.value)}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (composing.current || event.nativeEvent.isComposing))
                  event.preventDefault();
              }}
            />
            <Button type="submit" variant="primary" iconLeft={Search} disabled={!draft.trim()}>
              Search
            </Button>
          </div>
          <p className="message-search__hint t-subtle">
            {threadRootId ? "Search replies in this thread." : "Search all message history and replies in this room."}{" "}
            Matches literal text, ignoring case. Newest matches appear first.
          </p>
        </form>
        <ActionError error={results.error} />
        {results.isError && (
          <Button size="sm" onClick={() => void results.refetch()}>
            Retry search
          </Button>
        )}
        {term && results.isFetching && (
          <p className="message-search__status" role="status">
            Searching messages…
          </p>
        )}
        {term && !results.isFetching && !results.isError && !messages.length && (
          <p className="message-search__status" role="status">
            No matching messages.
          </p>
        )}
        {messages.length > 0 && (
          <div className="message-search__meta">
            <span className="t-eyebrow">Matches</span>
            <Badge tone="neutral">{messages.length}</Badge>
          </div>
        )}
        <ol aria-label="Search results" className="message-search__results">
          {messages.map((message) => {
            const params = new URLSearchParams({
              room: roomId,
              thread: message.thread_root_id ?? message.id,
              message: message.id,
            });
            return (
              <li key={message.id}>
                <p>
                  {message.body.slice(0, 800)}
                  {message.body.length > 800 ? "…" : ""}
                </p>
                <div className="message-search__row-foot">
                  <time className="t-tabular" dateTime={message.created_at}>
                    {new Date(message.created_at).toLocaleString()}
                  </time>
                  <Link
                    className="message-search__open"
                    to={`/channels?${params}`}
                    onClick={onClose}
                    aria-label={`Open ${message.thread_root_id ? "reply" : "message"}`}
                  >
                    <span>Open {message.thread_root_id ? "reply" : "message"}</span>
                    <Icon icon={ArrowUpRight} size={13} />
                  </Link>
                </div>
              </li>
            );
          })}
        </ol>
        {results.hasNextPage && (
          <Button variant="secondary" onClick={() => void results.fetchNextPage()} disabled={results.isFetching}>
            Load older matches
          </Button>
        )}
      </div>
    </Modal>
  );
}
