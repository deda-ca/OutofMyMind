# Records: collections you keep by talking

> **Status: built, steps 1 to 6 (2026-12-05), for the owner to try ([What to try](#what-to-try)).** Step 8 of [Ledger DB's order of work](ledger-db.md#order-of-work) ("Collections Jarvis keeps: the Records tool"), and step 5 of [A2UI's](a2ui.md#order-of-work), whose saved views are its main user. Reviewed by the owner 2026-12-05: every open question answered as recommended ([Decided](#decided)), and [A2UI's design](a2ui.md) changed to match. Built: Ledger DB's changes, the fields and the query, `db.records` and History's naming, `RecordModel`, the 🗂️ Records tools, the routes and the API client ([Built: notes](#built-notes)). Not built yet: step 7 (the owner's trial) and step 8 (Assistant → Records).

Some records belong to no app: meals, sleep, weight, workouts, a reading list, the car's oil changes. Today each is a Markdown table in `workspace/logs/`, which a skill's instructions spend most of their words laying out, and which the model adds up by hand (and gets wrong). **Records** lets the owner make a collection by talking ("keep track of my oil changes: the date, the odometer and the cost"), each a typed collection in the ledger, `user.<name>`, with a 🗂️ **Records** tool for the model, and one query language shared by the tool (`records__find`) and A2UI's saved views (a view's `sources`).

```
You:     Keep track of my car's oil changes: the date, the odometer in km, what it cost, and where.
Jarvis:  Made the collection oilChange: on (date, today unless you say), odometer (km), cost ($), place.   ← records__create_collection
You:     I had the oil changed today at Jiffy, 84,200 km, 79 dollars.
Jarvis:  Logged an oil change on Sat 5 Dec: 84,200 km, $79, Jiffy.                                       ← records__add
You:     How much have I spent on oil changes this year?
Jarvis:  $236, over 3 oil changes.                                                                       ← records__find, sum
```

## What it is

| Part                    | What                                                                                                                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A collection**        | `user.<name>` in `db.ledger`: its fields, stored as data in its record in collection 0 (a JSON Schema, which the ledger checks every record with, and a few words for people and the model). History `forever`. |
| **A record**            | One row: `_id` and its fields, plain JSON (a date is a string), checked against the fields on every write, by whoever writes it.                                                                                |
| **The query**           | `{ collection, where, sort, limit, skip }` for rows, or with `sum`, `count`, `avg`, `min` or `max` for one figure. The tool and the views take the same one.                                                    |
| **🗂️ Records (tools)**  | `records__collections`, `find`, `add`, `change`, `delete`, and `create_collection`, `change_collection`, `delete_collection`.                                                                                   |
| **`RecordModel`**       | The one way into `user.*`: the tools, the views' buttons (`addRecord`, `changeRecord`, `deleteRecord`) and the screen all go through it, so the rules are in one place.                                         |
| **Assistant → Records** | The collections, their fields and counts, and their records, to look at and tidy (delete, delete a collection for good). Not where collections are made: that is by talking ([The screen](#the-screen)).        |

It is **core, not a plugin**: it reaches nothing outside Jarvis's own data ([v3: Plugins → the principle](v3-plugins.md#the-principle-the-core-is-data-plugins-reach-the-outside)), and views, skills and History rely on it.

**What it isn't**: a database the model can use for anything. A note, a recipe or a plan is a document in the workspace; a to-do, a memory or a person belongs to its app, with its rules ([Ledger DB → What lives where](ledger-db.md#what-lives-where)). Records are for **the long tail of logs and lists**: rows with the same fields, looked up, sorted, filtered and added up. When one grows rules of its own, it becomes an app ([Later](#later)).

## Fields

A collection has up to 30 fields, in order. Each has a **name** (camelCase, as a key in code: `calories`, `bodyFat`, `odometer`), a **kind**, and a few options.

### The kinds

| Kind       | Holds                      | Stored as                                         | Checked                                                              | Its options                     |
| ---------- | -------------------------- | ------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------- |
| `text`     | Words                      | A string                                          | At most `max` characters (1,000 unless set; 20,000 at most)          | `max`                           |
| `number`   | A quantity                 | A JSON number                                     | Finite; `min`, `max`; whole with `integer`                           | `unit`, `min`, `max`, `integer` |
| `yesNo`    | Yes or no                  | `true` or `false`                                 |                                                                      |                                 |
| `choice`   | One of a fixed list        | A string, one of `options`                        | One of `options` (1 to 50, each at most 60 characters, no two alike) | `options`                       |
| `date`     | A day                      | `"2026-12-05"`                                    | A real day                                                           | `default: "today"`              |
| `datetime` | A moment: a day and a time | `"2026-12-05T17:22:00.000Z"` (an instant, in UTC) | A real time                                                          | `default: "now"`                |

And on any field: **`required`** (a record without it is refused; an empty text counts as none), **`default`** (a value of its kind, used when a record is added without one; `"now"` for a `datetime`, `"today"` for a `date`), and **`description`** (for the model: "estimated when unsure"; at most 200 characters).

- **Two date kinds, as A2UI's note asked** ([A2UI → The owner's three logs](a2ui.md#the-owners-three-logs): "a point for its design, step 8"). A meal, a weighing and a bedtime are **moments** (`datetime`): stored as an instant, shown in the owner's time zone. A birthday, an oil change or a book finished are **days** (`date`): stored as the day, with no time zone, so 5 December is 5 December wherever it is read. One kind that "keeps a time when given one" was the other way: it leaves every query and every column guessing which it holds.
- **Empty is missing.** An optional field with no value isn't stored at all: `null` and `""` given for it are taken as "none", and changing a field to `null` or `""` takes it off the record. So "empty" has one meaning in a query (`empty: true`) and in a view.
- **A choice from a view.** A2UI's `ChoicePicker` gives a list even for one choice (`"meal": ["Evening"]`); a one-item list for a `choice` field is taken as its value, from any caller ([A2UI → Its buttons](a2ui.md#its-buttons-host-functions)).
- **Units are a label.** `unit: "kcal"` is shown and said ("385 kcal"), never converted. A collection that holds values in more than one unit says so with a field of its own (`user.weight`'s `unit`: one of kg, lb). Conversion is [Later](#later).
- **Names.** A field's name is a letter, then letters and digits, at most 40 (`^[a-z][a-zA-Z0-9]{0,39}$`), unique in its collection without case; `_id` is the record's id, never a field. Shown on the screen made into words (`bodyFat` → "Body fat").
- **No list kind in v1** (a list of tags, of several choices): nothing the owner keeps needs one yet ([Decided](#decided), 2).

### Where the fields are kept

**In the collection's record in collection 0, and nowhere else**, so the file describes itself and a collection is carried forward from the file alone ([Ledger DB → The collections Jarvis keeps](ledger-db.md#the-collections-jarvis-keeps)). The record has two parts:

- **`schema`: what is checked**, as JSON Schema: each field's type, format, `enum`, `minLength`, `maxLength`, `minimum`, `maximum`, which are required, and `additionalProperties: false` (a misspelt field is refused, not dropped). The ledger makes it into zod at open (`z.fromJSONSchema`) and checks every record with it, as for any collection kept in the file. Tried in zod 4.6: `format: "date"` and `"date-time"` refuse a day or a time that isn't one, and an unknown field is refused.
- **`info`: what only people and the model read**: the collection's description, its noun, the field that names a record, an icon, and each field's description, unit and default. **A new field of the package's**, the caller's own JSON as a change's meta is, never read by the package ([Changes to Ledger DB](#changes-to-ledger-db)).

```json
{
    "name": "user.meal",
    "kind": "file",
    "history": "forever",
    "load": "start",
    "parent": null,
    "version": 1,
    "schema": {
        "type": "object",
        "properties": {
            "at": { "type": "string", "format": "date-time" },
            "meal": { "enum": ["Late night", "Morning", "Mid-morning", "Lunch", "Afternoon", "Evening"] },
            "food": { "type": "string", "minLength": 1, "maxLength": 1000 },
            "amount": { "type": "string", "maxLength": 1000 },
            "calories": { "type": "number", "minimum": 0 },
            "notes": { "type": "string", "maxLength": 1000 }
        },
        "required": ["at", "food"],
        "additionalProperties": false
    },
    "info": {
        "description": "What was eaten or drunk, one food a record.",
        "noun": ["meal", "meals"],
        "title": "food",
        "icon": "🍽️",
        "fields": { "at": { "default": "now" }, "calories": { "unit": "kcal", "description": "Estimated when unsure, with 'estimated' in the notes." } }
    }
}
```

Why split them: **a change of `schema` raises the collection's version and writes every record again** (the ledger carries the current records to the new schema in the same change, and checks each), and **can't be undone** (the ledger refuses to undo a schema's change). A description reworded or a unit added checks nothing, so it shouldn't cost 3,000 new versions or lose undo: a change of `info` alone is a new version of the collection's record only, undone like any change. The other way, a Jarvis collection beside collection 0 holding the words, was considered and left out: two records to keep in step for one collection, and the file no longer describing itself whole ([Decided](#decided), 1).

- **The kind is read from the schema**, not stored twice: `type: "string", format: "date-time"` is a `datetime`, `enum` a `choice`, and so on, by one pure function and its inverse (`fieldsToStored`, `storedToFields`), tested to round-trip every kind and option.
- **The order of the fields** is the order of `properties`.
- **The noun** is what History and the model call a record ("the meal 'Apple'"): `[one, many]`, made from the name when not given (`oilChange` → "oil change", "oil changes"). **The title** is the field that names a record: given, or the first required text field, else the first text field, else the first date (formatted), else none ("the oil change").
- **Defaults are applied by `RecordModel`** when a record is added, not by the schema: "now" is no value JSON Schema can hold, and a default kept in the schema would also be written into old records when they are read.

## Collections

### Names

**`user.` and a name**: a letter, then letters and digits, at most 40, singular and camelCase as Jarvis's own are (`user.meal`, `user.oilChange`, `user.book`). The tools take the name with or without `user.` and always answer with it.

- **No clash with Jarvis's own** is possible: none of them starts with `user.` (`auth.`, `ai.`, `assistant.`, `settings`, `plugin.`, `vault.`, `app.`, `state`, and `system.`, which is the package's), and a test holds it: no collection the code declares starts with `user.`. A plugin's collections, when plugins have them ([v3: Plugins](v3-plugins.md)), are under their own prefix.
- **Unique without case**: `user.Meal` beside `user.meal` is refused.
- **Only `RecordModel` opens `user.*`, and it opens nothing else.** Every way in (the tools, a view's buttons, the routes) names a collection that must start with `user.`, so no tool, view or route of Records can reach the sign-in, the settings, the Vault, the to-dos or anything of Jarvis's, whatever it is given ([Limits and safety](#limits-and-safety)).

### Made and changed by talking

| What                                                                                       | Through the ledger                                                                                 | The records                                                                                           | Undone by "undo"               | Asks first                          |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------ | ----------------------------------- |
| **Make a collection**                                                                      | `createCollection(name, { schema, info })`                                                         | None yet                                                                                              | Yes, while it holds no records | No                                  |
| **Words only**: description, noun, title, icon, a field's description, unit or default     | `updateCollection(name, { info })`: the collection's record, its version unchanged                 | Untouched (a unit changed converts nothing)                                                           | Yes                            | No                                  |
| **Add a field**                                                                            | `updateCollection(name, { schema, info })`, no step                                                | Written again at the new version, as they were; the field empty                                       | No: a schema's change          | Yes                                 |
| **Add a required field**                                                                   | The same, with `{ add: { field, value } }`: the value given for the records already there (`fill`) | Each gets the value                                                                                   | No                             | Yes                                 |
| **Rename a field**                                                                         | `{ rename: [from, to] }`                                                                           | Carried to the new name                                                                               | No                             | Yes                                 |
| **Drop a field**                                                                           | `{ drop: field }`                                                                                  | Lose it; its values stay in the file, in the versions before (System → Database shows them as stored) | No                             | Yes                                 |
| **Change a field's checks**: options added or removed, `required`, `min`, `max`, `integer` | `{ schema }`, no step (or `add` when made required, with `fill`)                                   | Written again; **refused first** if any record wouldn't pass, saying how many and which               | No                             | Yes                                 |
| **Rename the collection**                                                                  | `renameCollection(from, to)`: its number stays, no record is touched                               | Untouched                                                                                             | Yes                            | Yes: its views name it              |
| **Delete the collection**                                                                  | `dropCollection(name)`: every record deleted with it, in one change                                | Deleted (a version each), still in their history                                                      | Yes: they all come back        | Yes                                 |
| **Delete it for good** (purge)                                                             | `purgeCollection(name)`                                                                            | Gone from the file, every version                                                                     | Never                          | Only on the screen, typing its name |

- **One call, one change.** A `records__change_collection` that renames one field, drops another and adds a third is one `updateCollection` with the three steps, so it is one version of the schema and one change. Renaming the collection is a call of its own: it can be undone, a field change can't, and one answer saying which part was undone would be one too many.
- **A kind changed** (text to number) **is refused** in v1: "add a new field, copy the values with records\_\_change, and drop the old one", or [Later](#later)'s `convert`. So is **an option renamed** (Snack → Snacks): the records holding it would fail the new schema. Add the new option, change the records, then remove the old one. A step that renames a value is [Later](#later).
- **Checked before it is written.** `RecordModel` runs every current record through the new schema first and refuses with the count and the first few ("12 records are 'Snack': change them first, or keep the option"), rather than letting the ledger stop at the first record in words meant for a developer.
- **Old versions follow** as the ledger does for any collection kept in the file: migrated through the stored steps when read, so History reads them with today's names ([Ledger DB → Changing a schema](ledger-db.md#changing-a-schema)). A version that fails today's checks (an option since removed) is left out where it is read, and undoing a record's change from before is refused, naming why.

### Why this isn't migration code

The owner's rule is no migration code: Jarvis is unreleased, so a change of shape in the app's own data is done by hand, or by a throwaway script, never by code kept to carry old data forward. Records doesn't break it. **What it carries forward is the owner's own change, asked for in words**, through three generic steps (`rename`, `add`, `drop`) that are data in the collection's record and are already built in the package ([Ledger DB → Its calls](ledger-db.md#its-calls), `updateCollection`). There is no function per version, no old shape kept in the code, and nothing that runs at start looking for old data: the steps are a feature, as "rename this column" is in a spreadsheet. The app's own collections keep the rule.

### Undoing a change of fields

The ledger refuses to undo a change of schema, and Records doesn't work round it in v1:

- **So a change of fields asks first**, with what it does in words and what it touches: "Rename km to odometer in oilChange (3 records). The view Car log uses km. This can't be undone with undo." The owner's Allow is the safeguard undo would have been.
- **Nothing is lost.** Every record's versions before the change are kept (history `forever`), a dropped field's values with them; a field added by mistake is dropped again by asking.
- **"Undo that" after one says so**, through History's refusal (`api.change.schemaChange`: "A change of a collection's fields can't be undone: ask Jarvis to change it back"), and the model offers the change that reverses it.
- **Reversing it for the owner** (rename back, drop the field just added, a dropped field brought back from the versions before it) is [Later](#later): `ChangeModel` handing a change of a `user.*` schema to `RecordModel.reverse`, which writes the opposite change forward ([Decided](#decided), 5).

## Records

- **Added, changed, deleted by `RecordModel`**, each call one change with its meta (`by`, the action, the conversation or the view), checked by the collection's schema in the ledger, after `RecordModel` has applied the defaults, taken empty values out, and turned a one-item list into a choice.
- **Up to 50 records a call** for `add`, `change` and `delete`, in one change: "keep my reading list as records" reads the file and adds its rows 50 at a time, each call undone as one.
- **Dates from the model as said, worked out by the tool.** `records__add` and `records__change` take a date as the owner said it ("now", "this morning at 8", "yesterday 7pm", "friday", "2026-12-04 19:30", "-2h") and the tool works it out in the owner's time zone, with `@jarvis/shared`'s `parseDate` and `parseTime` (the schedules' and to-dos'), and says it back ("Sat 5 Dec 08:00"). As the to-do tools, the model never works out a date ([Tools → Built-in tools](tools.md#built-in-tools)). A view and the routes send ISO: with a zone or `Z` as given, without one (`2026-12-05T08:00`, from a `DateTimeInput`) in the owner's.
- **A delete is a version** with no body, as every delete in the ledger: gone from every query, kept in History, undone like any change.
- **History `forever`, loaded at start**: records are found by their fields, so they are held in memory as Jarvis's small collections are ([Ledger DB → In memory](ledger-db.md#in-memory)); at the limits below, all of them together are tens of MB.

## The query

One shape, `RecordQuerySchema` in `types/record.ts`, for `records__find`, a view's `sources` ([A2UI → Its data: sources](a2ui.md#its-data-sources)), and the screen. It is A2UI's, made exact:

```json
{ "collection": "user.meal", "where": { "at": { "after": "-30d" } }, "sort": ["at", "desc"], "limit": 1000 }
{ "collection": "user.meal", "where": { "at": { "on": "today" } }, "sum": "calories" }
{ "collection": "user.oilChange", "where": { "on": { "after": "startOfYear" }, "place": { "contains": "jiffy" } }, "sum": "cost" }
```

| Key                        | Is                                                                                                                                                                                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `collection`               | `user.<name>`, required.                                                                                                                                                                                                                |
| `where`                    | Fields and what they must be, all of them (and). A plain value is "equal": `{ "meal": "Lunch" }`. An object holds operators, all of which must hold: `{ "at": { "after": "startOfMonth", "before": "today" } }`.                        |
| `sort`                     | `[field, "asc" \| "desc"]`; a field or `_id` (the order they were added). Records with no value go last; ties by `_id`. Unset: the first `datetime` or `date` field, newest first, else `_id`, newest first.                            |
| `limit`, `skip`            | A page: `limit` from 1 to 5,000 (unset: 20 for the tool, 1,000 for a view; the tool takes at most 200), `skip` the records before it.                                                                                                   |
| `sum`, `avg`, `min`, `max` | A field: the answer is one figure, over **every** record that matches (`sort`, `limit` and `skip` don't apply). `sum` and `avg` of a `number`; `min` and `max` of a `number`, `date` or `datetime`. Records with no value are left out. |
| `count`                    | `true`: how many match; a field: how many match and have a value in it.                                                                                                                                                                 |

At most one of `sum`, `avg`, `min`, `max`, `count`.

### The operators

| Operator                 | Fields                     | Means                                                                                            |
| ------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------ |
| `eq`, `ne`               | All                        | Equal, not equal. Text is compared without case or accents ("Cafe" is "café"); a choice exactly. |
| `in`                     | `text`, `choice`, `number` | One of a list (at most 50).                                                                      |
| `contains`               | `text`                     | Has these words in it, without case or accents.                                                  |
| `gt`, `gte`, `lt`, `lte` | `number`                   | More than, at least, less than, at most.                                                         |
| `on`                     | `date`, `datetime`         | On that day, in the owner's time zone: `"today"`, `"yesterday"`, `"-1d"`, `"2026-12-04"`.        |
| `after`                  | `date`, `datetime`         | At or after: `"-30d"`, `"startOfWeek"`, `"2026-12-01"`.                                          |
| `before`                 | `date`, `datetime`         | Strictly before.                                                                                 |
| `empty`                  | All                        | `true`: has no value; `false`: has one.                                                          |

**An operator that doesn't fit its field is refused** in words the model can act on: "where.calories: contains is for text; calories is a number (use gt, gte, lt, lte, eq)". So is a field the collection doesn't have ("user.meal has no field 'protien' (fields: at, meal, food, amount, calories, notes)"), and a value that isn't one of a choice's options.

### Dates relative to now

Resolved when the query runs (a view: when it opens), **in the owner's time zone**: the machine's, as the schedules' and the to-dos' ([Decided](#decided), 3). Weeks start on Monday, as the master to-do's do.

| Value                                        | Means                                                                                                                         |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `now`                                        | This moment.                                                                                                                  |
| `today`, `yesterday`, `tomorrow`             | The start of that day.                                                                                                        |
| `startOfWeek`, `startOfMonth`, `startOfYear` | The start of this week (Monday), month, year.                                                                                 |
| `-30d`, `-12h`, `-2w`; `+3d`                 | That long before (or after) now, to the minute: `-7d` is the last 7 × 24 hours, a window that moves ([Decided](#decided), 4). |
| `2026-12-04`                                 | The start of that day.                                                                                                        |
| `2026-12-04T19:30`, `2026-12-04T19:30:00Z`   | That moment: without a zone in the owner's, with one as given.                                                                |

- **`on` takes the day of its value**: `on: "-1d"` is all of yesterday, `on: "today"` all of today.
- **On a `date` field** everything is by day: `after: "-7d"` is the day 7 days ago or later.
- **No months as `-3mo`** in v1: `-90d` or `startOfMonth` say it. Added with the first need.

### The answer

```ts
type RecordQueryResult = { kind: 'rows'; rows: RecordRow[]; total: number } | { kind: 'figure'; value: number | string | null; count: number };
```

- **Rows**: each record as JSON, `_id` and its fields, a `datetime` as its ISO string, a `date` as `"2026-12-05"`. `total` is how many matched, so the tool can say "20 of 46" and a view "more than shown".
- **A figure**: the number (a `min` or `max` of a date: its ISO string), `null` when nothing matched, and `count`, the records it is over.
- **What the model reads is words**, made from this by the tool ([The tools](#the-tools)); what a view gets is this, put in its data model under the source's name (`/meals` the rows, `/today` the value).

## The tools

🗂️ **Records**, a built-in provider (`apps/server/src/tools/records.ts`, `RecordsProvider`, over a `RecordBackend` that is `RecordModel`'s methods, as the To-do tools' is). **Every agent has its tools**, as every agent has Memory's and History's ([Decided](#decided), 9); the Tools screen can still turn the provider off.

| Tool                         | Effect      | Arguments                                                                                                                                                                                                                | Does                                                                                                                                                                                |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `records__collections`       | read        | `collection?`                                                                                                                                                                                                            | The collections, each with its description, fields, count, last record, and the views and skills that use it; or one.                                                               |
| `records__find`              | read        | A query ([above](#the-query)), `collection` with or without `user.`                                                                                                                                                      | Rows as lines, or one figure in a sentence.                                                                                                                                         |
| `records__add`               | write       | `collection`, `records` (1 to 50, field → value; dates as said)                                                                                                                                                          | Adds them, the defaults filled in; says each back with its id.                                                                                                                      |
| `records__change`            | write       | `collection`, `changes` (1 to 50: `{ id, fields }`; `null` empties a field)                                                                                                                                              | Changes them; says each as it is now.                                                                                                                                               |
| `records__delete`            | destructive | `collection`, `ids` (1 to 50)                                                                                                                                                                                            | Deletes them (undone like any change). **Asks when more than one** ([Decided](#decided), 7).                                                                                        |
| `records__create_collection` | write       | `name`, `description`, `fields` (1 to 30), `noun?`, `title?`, `icon?`                                                                                                                                                    | Makes it. **Doesn't ask**: it is empty and undone with undo ([Decided](#decided), 6). Answers with the fields as they were taken.                                                   |
| `records__change_collection` | destructive | `collection`, then either `rename` (the new name), or any of `description`, `noun`, `title`, `icon`, `add` (fields, each with `fill?`), `renameFields` (`[[from, to]]`), `drop` (names), `change` (`{ name, …options }`) | Changes it, in one change. **Asks** whenever the change can't be undone (any field added, renamed, dropped or its checks changed) or renames the collection; words alone don't ask. |
| `records__delete_collection` | destructive | `collection`                                                                                                                                                                                                             | Deletes it with every record, in one change (undone with undo). **Always asks**, saying how many records and which views and skills use it.                                         |

**After reading from outside** (`readOutside`: a web page, an email, an MCP server; [Tools → Asking before acting](tools.md#asking-before-acting)):

- **`records__add` and `records__change` ask**, showing what they will write ([Decided](#decided), 8). Logging a receipt from an email is a fair use; a page planting rows in the owner's weight log is not, and the ask is where the owner tells them apart. Each is undone like any change.
- **`records__delete` and the three collection tools refuse**: "Not done: this reply has read from outside (a web page, an email, an MCP server), and collections aren't changed or emptied on what that said. Ask {{user}} to ask again in a new message." As setup by talking's writes and A2UI's view tools do.
- **In a reply no one can answer** (a scheduled task's, `unattended`), a call that would ask isn't run, as for any tool; the rest run.

### What the model reads

The provider's lines in the system prompt (its `instructions`), short:

> Records: collections {{user}} keeps by talking (meals, weight, oil changes), a record per row with fixed fields. Pass dates as {{user}} said them ("now", "yesterday 7pm"); the tool works out the time and says it back. For totals, averages and counts use records\_\_find's sum, avg or count: never add up yourself. Make a collection only when {{user}} asks to keep track of something new and none fits.

**`records__add`'s description lists the collections** by name and description (`Tool.describe`, as `screen__open` lists the to-do lists), at most 30, so the model knows what exists without a call; their fields come from `records__collections` or a skill's `skill__load` ([A2UI → What a skill holds](a2ui.md#what-a-skill-holds)).

Answers are lines of words, dates in the owner's time zone with the weekday, numbers with their unit:

```
records__collections
user.meal 🍽️ What was eaten or drunk, one food a record. 1,284 records, the last at 12:22 today.
  at: date and time, required, default now · meal: one of Late night, Morning, Mid-morning, Lunch, Afternoon, Evening ·
  food: text, required · amount: text · calories: number (kcal), estimated when unsure · notes: text
  Views: Meals (view 12). Skills: Meal log.
user.oilChange 🛢️ An oil change of the car. 3 records, the last on Sat 5 Dec.
  on: date, required, default today · odometer: number (km) · cost: number ($) · place: text

records__find { collection: "meal", where: { at: { on: "today" } } }
5 meals today (Sat 5 Dec), newest first:
2236 · 12:22 · Lunch · Turkey sandwich · 1 sandwich · 385 kcal
2235 · 12:22 · Lunch · Coffee · 1 cup + ⅓ cup milk · 23 kcal · no sugar
...

records__find { collection: "meal", where: { at: { on: "today" } }, sum: "calories" }
Sum of calories, meals today (Sat 5 Dec): 1,021 kcal, over 5 meals.

records__add { collection: "meal", records: [{ food: "Apple", calories: 95, meal: "Evening" }] }
Added to user.meal: 2240 · 19:04 today · Evening · Apple · 95 kcal.

records__change_collection { collection: "car", renameFields: [["km", "odometer"]] }   (after Allow)
Changed user.car: renamed km to odometer (3 records). The view Car log uses km (its table, its add form): change it with view__change.
```

- **The failures are words the model can fix**: "user.meal 2240: calories must be a number (got 'about 95')"; "user.meal has no field 'calroies' (fields: …)"; "No collection user.meals: did you mean user.meal?"
- **A page of rows says what is left**: "20 of 46; the next with skip 20". A result is cut at the tool loop's 8,000 characters like any other ([Tools → The loop](tools.md#the-loop-runtoolloop)).
- **A change that breaks a view or names a skill's collection says so** in its answer (the field or collection, the views and skills that use it), at the moment the model can fix it ([A2UI → When a collection's fields change](a2ui.md#when-a-collections-fields-change)). Since A2UI's step 6 the views are named ("Views: Meals (view 12)", from `RecordModel.usedBy`); until skills have `collections` (A2UI's step 9) no skill is, and with nothing using a collection the line is left out.

## The domain through every layer

The domain is **`record`**, in the area **`assistant`** (the owner's data, as the to-dos are). The tool provider is `records`, as the Skill editor's is `skills` beside the domain `skill`.

| Where          | Name                                                                                                                                                                                                                                                                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Types          | `types/record.ts`: `UserCollectionNameSchema`, `RecordFieldSchema` (the kinds), `RecordCollectionCreateSchema`, `RecordCollectionChangeSchema`, `RecordQuerySchema`, `RecordAddSchema`, `RecordChangeSchema`; `RecordCollectionView`, `RecordQueryResult`. `UserCollectionNameSchema` and `RecordQuerySchema` are the names A2UI's `types/view.ts` already uses.   |
| Pure functions | `models/record-fields.ts` (fields to the stored `schema` and `info`, and back; a record's defaults and empty values), `models/record-query.ts` (a query checked against the fields, its dates resolved with a clock and a time zone, matched, sorted, paged, added up). Tested on their own.                                                                       |
| Database       | `db.records`: `collections()`, `collection(name)`, `create(name, stored)`, `update(name, stored, steps)`, `rename(from, to)`, `drop(name)`, `purge(name)`, `find(name, predicate, { sort, skip, limit })`, `all(name)`, `insertMany(name, docs)`, `updateMany(name, changes)`, `deleteMany(name, ids)`; over the ledger's collection calls. Each write one change. |
| Model          | `models/record.ts`: `RecordModel`, `Model.record`; log module `'Record'` in `LOG_MODULES`.                                                                                                                                                                                                                                                                         |
| Routes         | `/api/v1/assistant/record…` on the `authed` router ([below](#routes)).                                                                                                                                                                                                                                                                                             |
| Error keys     | `api.record.*` ([below](#error-keys)).                                                                                                                                                                                                                                                                                                                             |
| API client     | `api.record.collections()`, `.collection(name)`, `.find(name, query)`, `.add(name, records)`, `.change(name, changes)`, `.delete(name, ids)`, `.deleteCollection(name)`, `.purgeCollection(name, confirm)`.                                                                                                                                                        |
| Screen         | `assistant-record` (`/assistant/record`, `/assistant/record/:collection`), `pages/assistant/RecordPage.vue`; text `menu.item.record`, `menu.card.record`, `assistant.record.*`; in `MENU_SCREENS` with "collections the user keeps by talking: meals, weight…".                                                                                                    |
| Tools          | 🗂️ Records, `records__…` ([The tools](#the-tools)).                                                                                                                                                                                                                                                                                                                |
| History        | `CHANGE_APPS` gains `record`; `CHANGE_NOUNS` gains `collection` ([Naming for Undo](#naming-for-undo)).                                                                                                                                                                                                                                                             |

**`db.records`, not `db.assistant.record`**: the queries are grouped `db.<area>.<entity>`, and an entity is one collection; Records' collections are many and made while running, so its queries take the collection's name, under a group of their own ([Decided](#decided), 14).

**Who holds what.** `RecordModel` holds no state: it reads the collections from the ledger each time (`listCollections` is in memory, and a collection's zod schema is the ledger's). So an undo of a collection's change needs no follower to bring it in step ([Undo → When an undo changes what a model holds](undo.md#when-an-undo-changes-what-a-model-holds)).

### Routes

On the `authed` router; every one that writes answers with `Jarvis-Change` ([Undo → After a change on a screen](undo.md#after-a-change-on-a-screen)), so the screen shows the Undo toast.

| Route                                              | Body                       | Answer                                                                                                         |
| -------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/assistant/record`                     |                            | `{ collections: RecordCollectionView[] }`                                                                      |
| `GET /api/v1/assistant/record/:collection`         |                            | `RecordCollectionView`: its fields, count, last record, views and skills. `404 api.record.collectionNotFound`. |
| `POST /api/v1/assistant/record/:collection/find`   | a query, less `collection` | `RecordQueryResult`. `400 api.record.queryInvalid` with the problems as `issues`. A `POST`: a query is JSON.   |
| `POST /api/v1/assistant/record/:collection`        | `{ records }`              | `{ records }` as added. `422 api.record.invalid` with the schema's words as `issues`.                          |
| `PATCH /api/v1/assistant/record/:collection`       | `{ changes }`              | `{ records }` as they are now. `404 api.record.notFound`.                                                      |
| `POST /api/v1/assistant/record/:collection/delete` | `{ ids }`                  | `{ success }`: those records deleted. A `POST`, since a `DELETE` carries no body.                              |
| `DELETE /api/v1/assistant/record/:collection`      |                            | `{ success }`: the collection deleted with its records (undone with undo).                                     |
| `POST /api/v1/assistant/record/:collection/purge`  | `{ confirm }`              | `{ success }`: gone from the file. `400 api.record.purgeConfirm` unless `confirm` is the collection's name.    |

`:collection` is the whole name, `user.meal`. **No route makes or changes a collection** in v1: collections are made by talking, and the screen is for looking and tidying ([The screen](#the-screen)). Where A2UI's views call Records, they call `RecordModel` from `ViewModel`, not these routes.

```ts
interface RecordCollectionView {
    name: string; // 'user.meal'
    description: string;
    noun: [string, string];
    title: string | null; // the field naming a record
    icon: string;
    fields: RecordField[];
    count: number;
    last: string | null; // when the newest record was added (ISO)
    views: { id: number; name: string }[]; // the views that may change it or read it (A2UI step 6)
    skills: { id: number; name: string }[]; // empty until skills have `collections`
}

interface RecordField {
    name: string;
    kind: 'text' | 'number' | 'yesNo' | 'choice' | 'date' | 'datetime';
    required: boolean;
    description?: string;
    default?: string | number | boolean;
    unit?: string;
    options?: string[];
    min?: number;
    max?: number;
    integer?: boolean;
}
```

### Error keys

Each with its text in `en.ts`:

| Key                                              | When                                                                                           |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `api.record.collectionNotFound`                  | No such `user.*` collection (or a name that isn't `user.*`: the same answer, nothing to probe) |
| `api.record.notFound`                            | A record id that isn't in the collection                                                       |
| `api.record.invalid`                             | A record its fields refuse; `issues` say which and why                                         |
| `api.record.queryInvalid`                        | A query that doesn't fit the collection; `issues`                                              |
| `api.record.nameInvalid`, `api.record.nameTaken` | A collection's or field's name                                                                 |
| `api.record.fieldsInvalid`                       | A collection's fields: a kind, an option, a default that isn't of its kind                     |
| `api.record.changeRefused`                       | A change of fields some records wouldn't pass (`params`: how many), or a kind changed          |
| `api.record.tooMany`                             | Over a [limit](#limits-and-safety) (`params`: which, and the limit)                            |
| `api.record.purgeConfirm`                        | A purge without its name typed                                                                 |
| `api.change.schemaChange`                        | History: undoing a change of a collection's fields ([above](#undoing-a-change-of-fields))      |

## The screen

**Assistant → Records** ([Decided](#decided), 11), for **looking and tidying**: the owner sets things up by talking, and a screen is for status and testing ("build only what is used"). Collections are made and changed by talking; records are added and edited by talking and in views.

```
┌ Records ─────────────────────────────────────────────────────────┬──────────────────────┐
│ 🍽️ meal   What was eaten or drunk, one food a record.    [⋯]     │ 🍽️ meal        1,284 │
│ at · meal · food · amount · calories (kcal) · notes              │ 😴 sleep         212 │
│ ──────────────────────────────────────────────────────────────── │ ⚖️ weight         96 │
│ Sat 5 Dec 12:22  Lunch  Turkey sandwich  1 sandwich   385   🗑   │ 🛢️ oilChange       3 │
│ Sat 5 Dec 12:22  Lunch  Coffee           1 cup ...     23   🗑   │                      │
│ ...                                            [Show more]       │                      │
└──────────────────────────────────────────────────────────────────┴──────────────────────┘
```

- **The collections** in the right-hand panel (icon, name, count), as Assistant → Views lists views. The open one's description, its fields with their kinds (a hover gives each field's options, unit, default and description), and its records, newest first, 100 at a time.
- **A row**: click selects it, **🗑** deletes it (the Undo toast follows, as A2UI's views do: no confirm), its menu has **History** (`ChangeHistory.vue` for that record, with Restore).
- **A collection's menu `[⋯]`**: **History** (its changes, and its schema's), **Raw** (System → Database at that collection), **Delete** (asks, says how many records; undone from the toast), **Delete for good** (asks for its name typed; "can't be undone, and its records leave the file and its history").
- **Empty**: "Ask Jarvis to keep track of something: _keep track of my car's oil changes_".
- **It follows changes**: the page listens to the socket's `change` events and reads again when one names a `user.*` collection it shows, so a meal logged by voice appears.
- **The bubble**: the page describes itself (`useScreen`): `app: 'record'`, `title: 'Records › meal'`, the open collection's fields and the rows shown; a selected row is `{ kind: 'user.meal', _id, label }` (its title field), the same shape a view's selected row has, so "delete this one" or "make it 120 calories" goes to the Records tools with its id. Its actions (for `screen__act`): `select`, `unselect`, `open` a collection.
- **Its table**: built after Views' client (A2UI step 7), the page draws the records with `@jarvis/a2ui`'s `Table`, from a surface made by code (the `code` profile: a column per field, each formatted by its kind), so the app has one table of records, not two ([Decided](#decided), 12).

**How it relates to System → Database** ([Ledger Viewer](ledger-viewer.md)): the viewer is the raw, read-only view of every collection, Jarvis's included, for when something looks wrong: blocks, versions, typed JSON, the schema as JSON Schema. Records is the owner's view of the owner's collections only, in words: fields by kind, dates in the time zone, units, deletes and purges. Each links to the other (**Raw**; the viewer's collection page needs nothing new).

## Naming for Undo

History ([Undo → What a change is called](undo.md#what-a-change-is-called)) names each change by its first record's noun and title. Its naming is declared in code for each collection (`db/naming.ts`); Records' collections are made while running, so **their naming is read from their `info`**:

| Record                               | Noun                                                      | Title                                    | App      | Reads                                                                                                                                   |
| ------------------------------------ | --------------------------------------------------------- | ---------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A record of `user.meal`              | `info.noun` (`meal`, `meals`): the collection's own words | its `info.title` field (`food`): "Apple" | `record` | "Jarvis added the meal 'Apple'", "You deleted the meal 'Apple' and 2 more meals"                                                        |
| `user.meal`'s record in collection 0 | `collection` (a new noun, `undo.noun.collection`)         | its name less `user.`: "meal"            | `record` | "Jarvis made the collection 'meal'", "You changed the collection 'car' (fields)", "Jarvis deleted the collection 'test' and 12 records" |

- **The noun of a record is data, not an i18n key**: `ChangeLine` gains `nounText?: [string, string]` (and each `more` entry too), with `noun: 'record'` for the client's fallback; the screens put it in the sentence as written, as A2UI shows a view's own words ("{verb} the {noun} “{title}”" already takes any noun). The tools' English uses the same.
- **`namingOf(collection)` falls back to Records**: for `user.*`, the naming made from the collection's `info` (read from the ledger, not cached); and `KEPT_COLLECTIONS`, built today from the code's declarations, becomes a function `isKept(collection)` that is true for `user.*`, and for a record of `system.collection` whose collection is `user.*` (so History lists, and undoes, making and deleting a collection). Without this, History would drop every change to a `user.*` collection, as it drops the server's own today.
- **`change__undo`'s `kind`** takes a `user.*` name (`user.meal`), as the bubble's selection gives it.
- **The History screen's app filter** gains **Records**.
- **What can't be undone says why**: a change of fields (`api.change.schemaChange`), a purge (as today), and making a collection once it holds records ([Changes to Ledger DB](#changes-to-ledger-db)).

**The `change` events.** Every change to a `user.*` collection is published as today's `{ type: 'change', change, collections }`, its collections naming `user.meal`; a change to a collection's record in collection 0 names the collection too (`user.meal`, and `system.collection`), so a view of it reopens on a field change, and the Records screen reloads its list. No event of Records' own: the screens that show records (a view, Assistant → Records) listen for `change` and filter by name ([A2UI → Opening](a2ui.md#opening)).

## Limits and safety

| Limit                                      | Value                                                        |
| ------------------------------------------ | ------------------------------------------------------------ |
| Collections                                | 100                                                          |
| Fields in a collection                     | 30                                                           |
| Records in a collection                    | 100,000 (the meal log at 10 a day: 27 years); 250,000 in all |
| A record, as stored                        | 32 KB                                                        |
| A text field                               | 1,000 characters unless set, 20,000 at most                  |
| A choice's options                         | 50, each at most 60 characters                               |
| A name                                     | 40 characters; a collection's description 300, a field's 200 |
| Records in one `add`, `change` or `delete` | 50                                                           |
| Rows in one query                          | 200 for the tool, 5,000 for a view (A2UI's)                  |
| Values in an `in`                          | 50                                                           |

- **A view reaches only `user.*`**, and only the collections in its own list ([A2UI → Its buttons](a2ui.md#its-buttons-host-functions)); and since `RecordModel` opens nothing but `user.*`, neither the views nor the tools can name their way into Jarvis's own collections.
- **Records are data, never instructions.** A record may hold words Jarvis wrote from an email or a page; `records__find` returns them as the owner's records, and a view shows them as text. After reading from outside, writes ask and the rest refuse ([The tools](#the-tools)).
- **Every change is a version, by who made it** (the owner on a screen or in a view, Jarvis with its conversation), undone from History, the toast, or "undo that".
- **Nothing is purged by the model**: only the owner, on the screen, typing the collection's name.
- **Transient state isn't stored**: which collection is open on the screen, a page of rows, a query's answer are the page's, never records ([Ledger DB → Conversations and transcripts](ledger-db.md#conversations-and-transcripts): where reading stopped is the same).

## Changes to Ledger DB

Small, each with its tests in `libs/ledger-db/test/`:

1. **`info` on a collection's record**: `createCollection(name, { schema, info })`, `updateCollection(name, { info })` (with or without a schema: without one, the record's version only, its schema version unchanged and no document written), `info` in `listCollections` and `collectionHistory`, written as typed JSON, never read by the package. Undoing a change of `info` alone is allowed (the kind and version are unchanged), as it is today for a rename.
2. **Making a collection is undone only while it is empty**: an undo of a change that created a collection's record is refused (`not-undoable`, naming the collection) when the collection holds documents; otherwise they would be left in a collection that is gone. As a parent can't be deleted from under its children ([Ledger DB → Parents](ledger-db.md#parents)).
3. **Undoing a delete is refused when its name is taken again** (`exists`): a collection deleted, then another made with its name, then the delete undone.

Points 2 and 3 are read from the code (`stageCollectionUndo`), not tried: the build writes their tests first, and if the package already refuses, nothing is added.

## Changes to A2UI's design

The eleven changes this page asked of A2UI's design (the date kinds, relative dates, `count`, a source's answer, `ViewModel.problems`, a view open across midnight, `changeRecord`'s empty fields, the Records tools every agent's, History's words for a view's click, a collection renamed or deleted, adding a field asks) were made in [a2ui.md](a2ui.md) on 2026-12-05, once the owner had answered.

## v1 and Later

**v1** is what the owner's three logs and the oil changes need, and what views stand on:

- The field kinds `text`, `number`, `yesNo`, `choice`, `date`, `datetime`, with `required`, defaults (`now`, `today`), units as labels, `min`, `max`, `integer`, a text's `max`.
- Collections made, worded, renamed, deleted and purged; fields added (with `fill`), renamed, dropped, their checks changed when every record passes.
- The query: the operators, relative dates in the owner's time zone, sort, paging, and one figure (`sum`, `count`, `avg`, `min`, `max`).
- `RecordModel`, `db.records`, the routes, the API client; the 🗂️ Records tools; History's naming for `user.*`; Assistant → Records for looking and tidying.
- Ledger DB's three changes.

**Later**, each with its seam:

- **Undoing a change of fields** (rename back, drop again, a dropped field brought back from the versions before it): `ChangeModel` hands a refused `user.*` schema change to `RecordModel.reverse`, which writes the opposite forward. The data is all kept, so nothing is lost meanwhile.
- **Grouped figures** ("calories by day this week"): a query's `group: { field, by: day | week | month | value }` answering `{ kind: 'groups', groups: [{ key, value, count }] }`. Until then a view groups its rows itself (A2UI decided grouping is the view's) and the model asks for a day at a time.
- **`or`** in `where`, and **`fields`** to return only some fields (fewer tokens for the model).
- **A list kind** (tags, several choices), when a collection needs one.
- **A field's kind changed** (`convert`: text to number, a date to a datetime) and **an option renamed** (a package step `{ map: { field, values } }`), as data steps like the three there are.
- **Units converted** (kg and lb, km and miles) where a field says its unit and a query asks for another.
- **Making and changing collections on the screen** (a field editor), and editing records in the screen's table, for whoever wants a screen rather than a word.
- **A record purged** (one, not the whole collection), from its History.
- **Unique fields** (an ISBN in a reading list), when the package has them ([Ledger DB → Later](ledger-db.md#later)).
- **Search over records**: their text fields in [Search](search.md)'s index (`search: [the text fields]` in their declaration, from `info`).
- **Export and import** as CSV, and a skill shared with its collections and views ([A2UI → What a skill holds](a2ui.md#what-a-skill-holds)).
- **A collection's own time zone setting**, if the owner travels: until then the machine's.
- **Skipping the rewrite** when a schema only grows (an option added, an optional field): the package writes every record again on any schema change; it could leave them when the old ones pass as they are.
- **An app when a collection earns one** (its own screen and rules): its schema moves to `types/`, its records move over with a one-off script ([Ledger DB → Collections Jarvis keeps](ledger-db.md#collections-jarvis-keeps)).

## Order of work

Server, then API, then client, each step tested before the next. This is A2UI's step 5; A2UI's step 6 (views on the server) follows it.

1. **Ledger DB's three changes** ([Changes to Ledger DB](#changes-to-ledger-db)): `info`, the empty-collection rule for undoing a create, a taken name for undoing a delete. Tests first.
2. **The fields and the query, pure**: `types/record.ts`, `record-fields.ts` (every kind and option to `schema` and `info` and back; defaults, empty values, the one-item choice), `record-query.ts` (each operator by kind, each relative date with a fixed clock in a zone with daylight saving, a `date` field by day, sort with empties last, paging, each figure, the refusals' words).
3. **`db.records` and the naming**: the queries over the ledger's collection calls, each write one change with its meta; `namingOf` and `isKept` for `user.*` and their records in collection 0; `ChangeLine.nounText`; `api.change.schemaChange`. Tests: a collection made, changed (each step, records carried, refused when a record wouldn't pass), renamed, deleted and its undo, purged and gone from the file's bytes; History's lines; undo of a record's add; undo of a field change refused in words; no declared collection named `user.`.
4. **`RecordModel`**: the rules and the limits, dates as said, the answers; `usedBy(name)` returning no views or skills until they exist (the seam A2UI fills). **Filled by A2UI's step 6**: `usedBy` is async and returns the views that list the collection in their `collections` or read it in a source, by name (`ViewModel.usedBy`, given to `RecordModel` as `views`); skills stay empty until A2UI's step 9.
5. **🗂️ Records**: the eight tools, their descriptions and words, `Tool.describe`, the asks and the refusals. Tests through the tool loop with the echo responder: add with "yesterday 7pm", find with a sum, a field renamed after Allow, a delete of two that asks, writes after reading from outside asking, collection tools refused.
6. **Routes, error keys, the API client**, with `Jarvis-Change`.
7. **Tried by the owner** by voice, with the local models: "keep track of my oil changes", logging, "how much this year", a field added and renamed, a record deleted and each undone, History's lines. Before Views.
8. **Assistant → Records**, after A2UI's step 7 so its table is A2UI's `Table` ([Decided](#decided), 12).

The owner's three logs move afterwards, in a change of their own with their views ([A2UI → The one-off conversion](a2ui.md#the-one-off-conversion)): the throwaway script makes `user.meal`, `user.sleep` and `user.weight` through `RecordModel`, with the fields A2UI lists.

## What to try

By voice or in a conversation, with any agent (every agent has the 🗂️ Records tools), then System → History:

1. **"Keep track of my car's oil changes: the date, the odometer and the cost."** Jarvis makes `user.oilChange` without asking and says its fields back. History: "Jarvis added the collection “oilChange”".
2. **"I changed the oil yesterday at 84,200 km, $79 at Jiffy."** Logged with the day worked out ("Fri 4 Dec") and said back with its id. History names it by its own noun: "Jarvis added the oil change “Jiffy”" (or the day, when no text field names it).
3. **Log two or three more**, one "on March 1", one "today", then **"how much did I spend on oil changes this year?"**: `records__find` with `sum`, answered from the query ("$236, over 3 oil changes"), never added up by the model.
4. **"Add a field for the place"**, then **"rename odometer to km"**: each asks first, saying how many records it touches and that undo can't take it back. Allow. "Undo that" after one is refused in words (`api.change.schemaChange`), and Jarvis offers to change it back.
5. **"Delete the last oil change"**: one record, no ask; **"delete the first two"**: asks, listing them. "Undo that" brings them back.
6. **"Rename the collection to carService"**: asks; "undo that" puts the old name back. **"Delete the collection"**: asks, with its count; "undo that" brings it back with every record.
7. **"Undo"** right after making a new, empty collection takes it away; once it holds records, undo refuses, saying to delete it instead.
8. **System → History**, filtered by **Records**: the lines above, each with you or Jarvis, and the collection's own lines ("changed the collection “oilChange” (fields)").

Assistant → Records (the screen) is step 8, after Views' client: until then System → Database shows the records as stored.

## Built: notes

The choices made while building that the design left open, and what changed beyond it:

- **The time zone is the machine's**, through `Date`'s local methods, as decided (3). Tests run in America/Toronto with a fixed clock, across both daylight-saving changes.
- **Dates as said** are worked out by `models/record-dates.ts` (an extra file beside `record-fields.ts` and `record-query.ts`), with `@jarvis/shared`'s `parseTime` for the time of day but day words of its own: `parseDate` is the to-dos' due words ("this week", "end of month"), which look ahead where a log looks back. It takes "now", "today", "yesterday 7pm", "this morning at 8", "friday", "next friday", "Dec 4", "2026-12-04", "2026-12-04 19:30", ISO with or without a zone, and "-2h"/"+3d". **A weekday alone is the latest one** (today included), "next" looks ahead; **a month and day without a year is the latest one, never in the future**; **a day without a time is now when it is today, else noon** ("this morning" 08:00, "this afternoon" 15:00, "this evening", "tonight" and "last night" 19:00; "at 7" after the afternoon or the evening is 19:00, and "last night at 1" is 1 am, after midnight).
- **`eq` and `ne` on a date field mean "on" and "not on"** that day; on other fields, as written.
- **A `limit` over the most is clamped**, not refused (the tool's 200, a view's 5,000): the model asking for 500 gets 200 and "200 of 412; the next with skip 200".
- **`db.records.find` isn't built**: a query runs in memory over `db.records.all(name)` (the collections are loaded at start), so the matching lives in one pure place, `record-query.ts`. `updateMany` is `replaceMany` (the model merges a change over the record and writes it whole); `lastAdded(name)` is new, for a collection's `last`.
- **Field names are found without case** in a record given (`Calories` is `calories`) and in a change of fields; choices too (`lunch` is `Lunch`). Numbers are taken from text where they plainly are ("84,200"), yes and no from "yes"/"no".
- **A required field added without `fill`** to a collection that holds records is refused before writing, with how many and which ("2 records (…) have no place: give fill…"), as an option removed that records hold.
- **`records__change_collection` refuses a rename with other changes** in the same call, saying to make it a call of its own (it is undone, a change of fields isn't).
- **The title follows its field**: renamed with it, and when its field is dropped the collection falls back to the first text field.
- **`api.record.*` errors carry their words as `issues`** of zod's `custom` code (the message is the English the tools read; the screen will show it as is). `api.record.collectionNotFound` gives the closest name in `data.closest`. A route's `:collection` that isn't `user.*` is answered `404 collectionNotFound`, like one that isn't there.
- **History, beyond the design**: a change of a collection's own record reads "(fields)", "(words)" or "(name)" for what changed, and its records come after it ("deleted the collection “test” and 12 records"); the History tools' `kind` takes `user.oilChange`; two new refusals, `api.change.collectionNotEmpty` (making a collection, undone once it holds records) and `api.change.nameTaken` (a drop or rename, its old name taken since), with their text in `en.ts`. The ledger's own records of Jarvis's collections in collection 0 (written at open, by the server) are kept out of the **Records** filter. The client's app filter links Records to System → Database until the screen exists.
- **Ledger DB, beyond its three changes**: the watchers are told of a collection's record too, with its names before and after (`ChangeEvent.names`), so History and the screens hear a collection made, renamed or dropped; the collection calls (`createCollection`, `updateCollection`, `renameCollection`, `dropCollection`, `purgeCollection`) answer with their change; `collection('system.collection')` reads collection 0's versions by a collection's number; and a change's records in a collection dropped since are named by its last name, not "(collection n)".
- **What is stored that wasn't**: a collection's record in collection 0 may hold `info` (optional, typed JSON, read by nothing in the package). No collection's record was rewritten, and none of the owner's data was moved: no `user.*` collection exists until one is made by talking.

## Decided

By the owner, 2026-12-05, each as recommended:

1. **The words in collection 0's record (`info`)**, a small new field of Ledger DB's, not a Jarvis collection beside it.
2. **The kinds in v1**: `text`, `number`, `yesNo`, `choice`, `date`, `datetime`; a list kind Later.
3. **The owner's time zone is the machine's**, with no setting.
4. **`-7d` is the last 7 × 24 hours** (a moving window); `today`, `startOfWeek` and `on` for whole days.
5. **A change of fields asks first and isn't undone in v1**; reversing it Later.
6. **`records__create_collection` doesn't ask.**
7. **`records__delete` asks only for more than one record.**
8. **After reading from outside, `records__add` and `records__change` ask**; delete and the collection tools refuse.
9. **The Records tools are every agent's**, as Memory's and History's.
10. **Renaming a collection is in v1.**
11. **The screen is Assistant → Records**, for looking and tidying; no making or editing on it in v1.
12. **The screen waits for Views' client** and draws with A2UI's `Table`.
13. **Purge only on the screen**, a whole collection, the name typed; never by the model.
14. **The queries are `db.records.*`**, taking the collection's name.
15. **The limits** as in [Limits and safety](#limits-and-safety).
16. **Grouped figures Later**; the model asks a day at a time meanwhile.

Already decided elsewhere, and followed here:

- **`user.<name>` collections in the ledger, versioned for ever, made by a Records tool**, with their fields kept as JSON Schema in their record in collection 0 and changed by data steps (`rename`, `add`, `drop`) kept in that record ([Ledger DB → Collections Jarvis keeps](ledger-db.md#collections-jarvis-keeps), [The collections Jarvis keeps](ledger-db.md#the-collections-jarvis-keeps)); the package's `createCollection`, `updateCollection` with steps, `renameCollection`, `dropCollection`, `purgeCollection` are built.
- **One query language** for `records__find` and a view's `sources`; only `user.*`; a view's buttons through the Records model, written as the owner, undoable; grouping and totals per row are the view's ([A2UI → Its data: sources](a2ui.md#its-data-sources)).
- **`records__change_collection` asks** ([A2UI → Building and changing a view by talking](a2ui.md#building-and-changing-a-view-by-talking)).
- **The owner's three logs move in a change of their own**, after Records and Views ([A2UI → Decided](a2ui.md#decided), 11).
- **"Undo" is the latest change by you or Jarvis**, a schema's change and a purge aren't undone ([Ledger DB → Changes](ledger-db.md#changes-undo-and-redo)).

## Later

Everything in [v1 and Later](#v1-and-later)'s Later list.
