// What a thread does, written against what it needs: somewhere to keep items,
// a provider to ask (a bare model or any composed agent), a source of ids, and
// someone to tell. No Electron and no tool-execution loop in here.
import {
  append,
  isEnd,
  isText,
  isToolCall,
  isToolInput,
  pendingToolCalls,
  textPart,
  toolResult,
  user,
  type PortableMessage,
  type Provider,
  type ToolResult,
} from "@ai-patterns/conversation";
import { path, type Tree } from "../../../shared/tree.ts";
import type {
  Item,
  ModelPart,
  Opened,
  Thread,
  ThreadEvent,
} from "../../../shared/threads.ts";

/**
 * Where threads are kept. Anything that can do these six things will do: a
 * map in memory, a file, a database. What it is given is plain JSON.
 */
export type ThreadStore = {
  thread(id: string): Promise<Thread | undefined>;
  /** Every thread, the one most recently added to first. A thread with no items comes after those with some. */
  threads(): Promise<readonly Thread[]>;
  /** Keeps the thread, in place of any thread with the same id. */
  putThread(thread: Thread): Promise<void>;
  /** Forgets the thread and every item of it. Nothing happens if it is not there. */
  removeThread(id: string): Promise<void>;
  /** The thread's items in the order they were added. None for a thread that is not there. */
  items(thread: string): Promise<Tree<Item>>;
  /**
   * Adds an item to the end of a thread. An item is never changed, and goes
   * only when its thread does. Refuses an id already in use in any thread,
   * and a parent that is not in this one.
   */
  addItem(thread: string, item: Item): Promise<void>;
};

export type Ports = {
  store: ThreadStore;
  /** Any Provider: a single model, or a composed agent loop (such as `agentLoop` / `loop`). */
  provider: Provider<PortableMessage, ModelPart | ToolResult>;
  newId: () => string;
  emit: (event: ThreadEvent) => void;
};

export type Threads = {
  /** Every thread, the one most recently added to first. */
  list(): Promise<readonly Thread[]>;
  /** The whole of one thread, or undefined if there is none by that id. */
  read(thread: string): Promise<Opened | undefined>;
  create(): Promise<Thread>;
  /**
   * Says `text` after the item `after`, or at the very start with null, and
   * has the provider answer. There is no separate way to fork: saying something
   * after an item that already has something after it is one. Throws if the
   * call fails.
   */
  send(thread: string, after: string | null, text: string): Promise<void>;
  /**
   * Has the provider answer what was said in the item `after`, which is not a
   * model turn. If it has been answered before, this answer is a fork beside
   * the others. Throws if the call fails.
   */
  answer(thread: string, after: string): Promise<void>;
  /**
   * Stops the answer on its way in the thread, if there is one. Whatever is
   * waiting on that answer then settles without an error.
   */
  stop(thread: string): Promise<void>;
  /** Puts the thread at `item`. */
  goTo(thread: string, item: string): Promise<void>;
  /** Names the thread. A name with nothing in it is refused. */
  rename(thread: string, title: string): Promise<void>;
  /** Removes the thread and everything in it. An answer on its way in it is stopped first. */
  remove(thread: string): Promise<void>;
};

const TITLE_LENGTH = 60;

/** A thread's title, from the first thing said in it: its first line with anything on it, cut to fit a list. */
export const titleOf = (text: string): string => {
  const line = (
    text.split("\n").find((candidate) => candidate.trim() !== "") ?? ""
  )
    .trim()
    .replace(/\s+/g, " ");
  // By code point, so a cut never lands inside one.
  const letters = [...line];
  return letters.length <= TITLE_LENGTH
    ? line
    : `${letters
        .slice(0, TITLE_LENGTH - 1)
        .join("")
        .trimEnd()}…`;
};

/** Whether a turn that was stopped is worth keeping: only if there is something in it to read. */
const readable = (message: PortableMessage) =>
  message.from === "model" && message.content.some(isText);

/**
 * A stopped turn without the calls it made, or the input of one it was still
 * writing. They were never run, and a call left in a history with no result
 * after it cannot be sent to the model again.
 */
const uncalled = (message: PortableMessage): PortableMessage =>
  message.from === "model"
    ? {
        ...message,
        content: message.content.filter(
          (part) => !isToolCall(part) && !isToolInput(part),
        ),
      }
    : message;

const isToolResultChunk = (
  chunk: ModelPart | ToolResult | { type: string },
): chunk is ToolResult => chunk.type === "tool_result";

export const createThreads = ({
  store,
  provider,
  newId,
  emit,
}: Ports): Threads => {
  // The answer on its way in each thread, and how to stop it.
  const answering = new Map<
    string,
    { stop: () => void; done: Promise<void> }
  >();

  /**
   * Does the one thing that may be going on in a thread at a time: the thread
   * can only be in one place. `work` is given a signal that `stop` aborts.
   */
  const alone = async (
    id: string,
    work: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> => {
    if (answering.has(id)) throw new Error("this thread is still answering");
    const controller = new AbortController();
    const done = work(controller.signal);
    answering.set(id, { stop: () => controller.abort(), done });
    try {
      await done;
    } finally {
      answering.delete(id);
    }
  };

  const existing = async (id: string): Promise<Thread> => {
    const thread = await store.thread(id);
    if (!thread) throw new Error(`no such thread: ${id}`);
    return thread;
  };

  /** The thread put at `item`, which must be one of its own; nothing is stored. */
  const at = async (thread: Thread, item: string | null): Promise<Thread> => {
    if (
      item !== null &&
      !(await store.items(thread.id)).some((known) => known.id === item)
    )
      throw new Error(`no such item in this thread: ${item}`);
    return { ...thread, current: item };
  };

  /**
   * Adds the messages one after another from where the thread is, and moves
   * the thread to the last. Only where the thread is changes: whatever else
   * is kept of it, such as its name, is read again and left as it is.
   */
  const extend = async (
    thread: Thread,
    messages: readonly PortableMessage[],
  ): Promise<Thread> => {
    const added: Item[] = [];
    let current = thread.current;
    for (const message of messages) {
      const item = { id: newId(), parent: current, message };
      await store.addItem(thread.id, item);
      added.push(item);
      current = item.id;
    }
    const moved = { ...(await existing(thread.id)), current };
    await store.putThread(moved);
    emit({ type: "changed", thread: moved, added });
    return moved;
  };

  const history = async (
    thread: Thread,
  ): Promise<readonly PortableMessage[]> =>
    thread.current === null
      ? []
      : path(await store.items(thread.id), thread.current).map(
          (item) => item.message,
        );

  /**
   * Streams from `provider` and persists each finished model turn and tool-result
   * batch as it completes. Works identically whether `provider` is a single model
   * or a multi-turn composed agent (`agentLoop` / `loop`).
   *
   * A turn that was stopped mid-stream is kept if there is anything in it to read,
   * without uncalled `tool_call` / `tool_input` parts. If stopped or failed while
   * tool calls from a persisted turn remain unanswered, synthetic error results are
   * recorded so the thread history can always be sent again.
   */
  const answer = async (from: Thread, signal: AbortSignal): Promise<void> => {
    let thread = from;
    let lastStored: PortableMessage | undefined;

    do {
      let arrived: PortableMessage[] = [];
      const flush = async (messages: readonly PortableMessage[]) => {
        if (messages.length === 0) return;
        thread = await extend(thread, messages);
        lastStored = messages.at(-1);
        arrived = [];
      };

      const recordUnanswered = async (why: string) => {
        if (!lastStored) return false;
        const missing = pendingToolCalls([lastStored, ...arrived]);
        if (missing.length === 0) return false;
        let combined: readonly PortableMessage[] = arrived;
        for (const call of missing) {
          combined = append(
            combined,
            toolResult(call, [textPart(why)], { error: true }),
          );
        }
        await flush(combined);
        return true;
      };

      try {
        for await (const chunk of provider({
          messages: await history(thread),
          signal,
        })) {
          if (isToolResultChunk(chunk)) {
            arrived = append(arrived, chunk);
            const stillPending = lastStored
              ? pendingToolCalls([lastStored, ...arrived]).length
              : 0;
            if (stillPending === 0) await flush(arrived);
            continue;
          }

          if (arrived.length > 0 && arrived.at(-1)?.from === "tool") {
            await flush(arrived);
          }
          emit({ type: "chunk", thread: from.id, chunk });
          arrived = append(arrived, chunk);
          if (isEnd(chunk)) await flush(arrived);
        }

        if (arrived.length > 0) {
          if (arrived.at(-1)?.from === "model") {
            throw new Error("stream ended without an end chunk");
          }
          await flush(arrived);
        }
      } catch (error) {
        if (!signal.aborted) {
          const msg = error instanceof Error ? error.message : String(error);
          await recordUnanswered(`Not run: ${msg}`);
          throw error;
        }
        // Stopped while a tool batch was running vs. stopped mid-model-stream.
        if (
          arrived.length === 0 &&
          (await recordUnanswered("Stopped before this finished."))
        ) {
          return;
        }
        // With nothing kept, this still tells the page that nothing is arriving any more.
        await extend(thread, arrived.filter(readable).map(uncalled));
        return;
      }
    } while (lastStored?.from === "model" && lastStored.end === "pause");
  };

  return {
    list: () => store.threads(),
    read: async (id) => {
      const thread = await store.thread(id);
      return thread && { thread, items: await store.items(id) };
    },
    create: async () => {
      const thread: Thread = { id: newId(), title: "", current: null };
      await store.putThread(thread);
      return thread;
    },
    send: (id, after, text) =>
      alone(id, async (signal) => {
        const thread = await at(await existing(id), after);
        // Named once, by the first thing said in it.
        if (thread.title === "")
          await store.putThread({ ...thread, title: titleOf(text) });
        await answer(await extend(thread, [user(textPart(text))]), signal);
      }),
    answer: (id, after) =>
      alone(id, async (signal) => {
        const thread = await at(await existing(id), after);
        const asked = (await store.items(id)).find((item) => item.id === after);
        // A model turn is an answer, not something to answer.
        if (asked?.message.from === "model")
          throw new Error(`nothing to answer in a model turn: ${after}`);
        await answer(await extend(thread, []), signal);
      }),
    stop: async (id) => {
      answering.get(id)?.stop();
    },
    // Not while an answer is on its way: storing it would move the thread back.
    goTo: (id, item) =>
      alone(id, async () => {
        await extend(await at(await existing(id), item), []);
      }),
    rename: async (id, title) => {
      const named = titleOf(title);
      if (named === "") throw new Error("a thread needs a name");
      const thread = { ...(await existing(id)), title: named };
      await store.putThread(thread);
      emit({ type: "changed", thread, added: [] });
    },
    remove: async (id) => {
      await existing(id);
      // Stop the answer on its way and let it settle, so nothing is added to a thread that is gone.
      const run = answering.get(id);
      run?.stop();
      await run?.done.catch(() => undefined);
      await store.removeThread(id);
      emit({ type: "removed", thread: id });
    },
  };
};
