# Search: by words and by meaning, across everything

> **Status: design (2026-12-03), not built.** Split from [Ledger DB](ledger-db.md), which it is built on: the database tells its listeners when a record changes ([Ledger DB → Search](ledger-db.md#search)), and everything here listens. It is step 5 of [Ledger DB's order of work](ledger-db.md#order-of-work), a release of its own, after Jarvis runs on the ledger.

Finding things is most of what Jarvis does: "what did Zoe say about the deadline", "that note about the boiler", "when did I last change the oil". A record is found by its id at once (the index from the headers); finding it by what it says needs more. There are three kinds of search, and each gets what it needs:

| Kind           | Example                                                          | How                                                                        |
| -------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **By a field** | the to-dos in a list, a person by name, records since Monday     | A loop over the collection in memory. Small collections; nothing to build. |
| **By words**   | "Zoe deadline", "boiler"                                         | The [word index](#the-word-index).                                         |
| **By meaning** | "that thing about car insurance", said as "premium" and "policy" | [Embeddings](#search-by-meaning), searched together with the words.        |

## Searching the bytes

Every record's JSON is in the file as UTF-8 bytes. To find "Zoe", the text is turned into bytes, the file is read in large pieces (most of it isn't [in memory](ledger-db.md#in-memory)), and each piece is searched with `buffer.indexOf`, a native search with no index at all: as fast as the disk reads, a gigabyte in a second or two. A match is a position; the table of where each block starts (searched by halves) gives its record, and only that record is decoded.

It costs nothing to keep and is never out of step, but it is a match of bytes, not a search: case counts ("zoe" isn't "Zoe"), it knows no words ("art" is found in "start"), it finds field names and JSON's escapes too, it can't rank, and it finds only the exact spelling, while speech-to-text writes "Liza" for "Lisa". So it is for **old versions and history** ("what did that to-do say last month"), for `check` and for debugging; not what Jarvis searches with.

## The word index

**What is indexed.** Each collection says which of its fields are text to search, where the collection is declared in code: a message's text, a transcript line's text, a memory's text, a to-do's title and notes, a person's names, a text read aloud. In the [collections Jarvis keeps](ledger-db.md#collections-jarvis-keeps), every text field. Only the current version of a record is indexed; history is searched by its bytes.

**Words.** A text is lowercased, its accents taken off (`normalize('NFKD')`), and cut into words with `Intl.Segmenter`. No stemming at first: a prefix finds "meeting" and "meetings".

**The index.** A `Map` from each word to the records that hold it and how often. Two things keep it small:

- **Short numbers.** Each record gets a small number of its own in the index, standing in for its 64-bit id, and each word's records are a `Uint32Array`, outside the heap like the bytes.
- **Few words.** The words used in a lifetime of English are a few hundred thousand, so the `Map`'s keys stay small, however many records there are.

**Kept in step.** Each change updates the index (the old version's words out, the new one's in), through the [engine's events](ledger-db.md#search). Building it from nothing means reading from the file and decoding every text there is and cutting it into words, messages and transcript lines included: milliseconds today (2 MB of records), but `Intl.Segmenter` reads only tens of MB a second, so it is seconds at 100 MB and a minute or more at a gigabyte. So it is built in the background at start, not before the server takes requests (until it is done, a search by words uses what is indexed so far and says so), and **saved to disk once building it takes more than a few seconds**: a file beside the database (`db.index`), with the change it was saved at; at start, the changes after that one are applied. It is only ever a cache: deleted, it is built again from the records, so it can't disagree with them for long.

**Queries.**

- **All the words**: "zoe deadline" finds the records with both.
- **Prefix**: "dead*", by a search by halves in the sorted list of words.
- **Near spellings**: words within one or two letters of a word asked for ("Liza" for "Lisa"), found in the list of words, not the records, so it is cheap. Turned on for names and transcripts, where speech-to-text misspells.
- **Phrases**: "the blue car". The index finds the records with all three words; their text then confirms the words are together. No positions are stored.
- **Filters**: collection, dates, speaker, conversation, person: checked against the records' fields in memory.
- **Ranking**: BM25, the usual score of a search engine (a rare word counts more than a common one; a short text that matches beats a long one), with a boost for what is recent.

**One query, one tool.** The database gets one query, `db.search({ text, collections, filters, limit })`, returning records with the words matched. Jarvis gets one tool, `search__find`, that searches everything it may read at once (memories, conversations, transcripts, to-dos, texts, people, its collections) and returns short snippets around the matches, with where each came from, so it can open the one it wants. `memory__recall`, Scribe's `transcript__search` and the Transcripts screen's search box move onto the same index.

**Apart from the engine.** The engine knows nothing of words. It tells whoever listens that a record changed (from this version to that one); the word index is a class of its own in `db/` that listens. The [vectors](#search-by-meaning), and any index on a field, listen the same way.

## Search by meaning

Words miss what was said differently: "the car insurance" when it was "the premium on the policy". An **embedding model** turns a piece of text into a vector, a list of numbers, so that texts that mean the same are close; a search turns the question into a vector too, and takes the pieces closest to it. This is Jarvis's main way of finding things: every piece of text worth finding gets its vector when it is written.

**The model.** An embedding model served by one of Jarvis's engines (llama.cpp's `/v1/embeddings`, through the [gateway](engines.md#the-gateway-one-entry-point-by-path)), named in the config like the voice models:

```jsonc
"ai": { "embedding": { "engine": "llama", "model": "<an embedding model>" } }
```

Which model is chosen by trying them once it is built (a small one runs on the CPU, beside the chat model). The database knows only "text in, vector out" and the vector's length; nothing depends on one model.

**Pieces.** A vector is made for a piece of text, not a whole record, so a long text doesn't blur into one point. Each collection says how its records become pieces, where it is declared, beside its words:

```ts
embed: (todo) => `${todo.title}\n${todo.notes ?? ''}`; // one piece; a long text is split
```

| What                                                        | A piece is                                                                                                                           |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| A memory, a to-do, a person, a skill, a record Jarvis keeps | The record (its text fields).                                                                                                        |
| A message                                                   | The message; a long one split at paragraphs, ~400 words a piece.                                                                     |
| A transcript                                                | A window of lines, ~1 minute or a speaker's turn, overlapping the next by a line or two, so a thing said across two lines isn't cut. |
| A workspace file                                            | A heading's section, or a few paragraphs ([The workspace in search](#the-workspace-in-search)).                                      |
| A text read aloud, a conversation's title                   | The text, split like a message.                                                                                                      |

**Made when written.** A change that writes a record puts its pieces in a queue; a worker sends them to the model in batches and writes the vectors. The record's change doesn't wait for its vectors: a write stays a few milliseconds, and a piece is searchable by meaning a moment later (by its words at once).

- **Model not running**: the queue waits (and the engine is started if Jarvis manages it), and search uses the words alone and says so.
- **The first start on the ledger** embeds everything already there, in the background, with its progress on the Maintenance page ("Embedded 12,340 of 20,000").
- **A new model chosen** makes every vector again, in the background. Vectors from two models can't be compared, so meanwhile a search by meaning uses the pieces the new model has done, and the words for the rest.

**Searching.** The question is made a vector (a few milliseconds), and compared with every vector in memory: all of a model's vectors are one block of memory, side by side, and the comparison is one pass over it (a dot product each). 100,000 pieces at 1,024 numbers is tens of milliseconds. No approximate index is needed until millions ([Later](#later)). Filters (collection, dates, person, conversation) are applied first, so a narrow search is faster still.

**Both at once.** Every search runs the words and the meaning together, and merges their two lists by rank (reciprocal rank fusion): a piece high in either comes up, a piece in both comes first, with a boost for what is recent. The words find what must be exact (names, numbers, "Zoe"); the vectors find what was meant. `search__find` and `memory__recall` always use both; a caller can ask for one alone.

**What it finds is a record.** A match is a piece; the result is its record (or file, and line), with the piece as the snippet, and a record matched by several pieces listed once.

### Where the vectors are kept

In the database, unlike the word index. The word index can always be built again from the records; a vector costs a call to a model, so it is kept.

- **A collection of their own**, `search.vector`: one record a piece, its parent the record (or workspace file) it was made from, history `none` (a vector is replaced, never edited).
- **Bytes, not JSON.** The vector is the block's body as raw bytes (flags bit 1), read straight into memory. Stored as int8 (each number one byte, scaled to the vector's largest), 1 KB at 1,024 numbers: a quarter of float32, with search results all but the same. As JSON it would be ~4 KB of digits, decoded on every load. The one kind of block whose body isn't JSON; `dump` prints it as base64.
- **What made it.** Each vector notes the model, the piece's place in its record (which piece, which lines), and a hash of the piece's text. A piece whose text is unchanged keeps its vector when its record changes in other fields; one whose text changed is made again.
- **Freed with its record.** A record deleted (or let go) takes its vectors with it, in the same change; undone, its pieces go back in the queue.
- **Space.** 100,000 pieces is ~100 MB, in memory and on disk, outside the heap.

## The workspace in search

The workspace's files (notes, recipes, receipts) are searched like records, by words and by meaning, so `search__find` finds "the boiler" (or "the heating") whether it was said in a conversation or written in `notes/house.md`. The files stay the truth; the database holds what search needs to find them.

- **A record per file**, in `workspace.file`: its path, size, time changed and a hash of its contents. History `none`: the file's own history is not the database's to keep.
- **A record per piece**, in `workspace.chunk`, its parent the file: a heading's section of a Markdown file, or a few paragraphs, with the text and where it starts (line). Its text is word-indexed and made a vector. The text is a copy, so a search and its snippet need no file read: the workspace is 220 KB today, and a copy costs little.
- **Kept in step.** At start, every file is compared with its record (size and time, then the hash when they differ); while the server runs, the folder is watched (`fs.watch`, recursive). A file changed, by Jarvis, on Assistant → Workspace, or in your own editor, has its pieces made again; a file deleted takes its records with it. A file's own history is kept in the ledger ([The workspace's history](ledger-db.md#the-workspaces-history)), not in Search's records; both use the same watcher.
- **Text only, at first**: `.md`, `.txt` and other text files. PDFs through the text [Files in conversations](attachments.md) already pulls out of them, and images through a vision model's description, later.
- **Opened as files.** A match says the file and line; Jarvis reads the file itself (as it does now) to see it whole.

## Later

- **An approximate vector index** (HNSW) if the pieces reach millions and one pass over them gets slow.
- **A reranker**: a small model that reorders the top matches by reading them with the question, if the merged list isn't sharp enough.
- **PDFs and images in the workspace** in search: their text, and a vision model's description.
- **Stemming**, if prefixes and near spellings miss too much.
