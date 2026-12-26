# 0001: One shared draft, and the church's own calendar days

- Status: Accepted
- Date: 2026-12-26

## Context

People write an announcement over days, often more than one of them, and what is on screens must not
change while they do. An announcement also starts and ends by itself, on days that mean something where
the church is. The design was approved on 2026-12-25. This record is what the database and the API hold
to because of it.

## Decision

### An announcement is an item with revisions

`announcements_items` is the announcement. `announcements_revisions` is what it says and when it shows.
A revision is the **draft**, the **published** one, or one that was **replaced**, and two partial unique
indexes let an announcement have at most one draft and one published revision.

A draft changes as people work. Publishing turns the draft into the published revision and the one before
it into a replaced one. The words and dates of a published revision never change, so anything that shows
one can keep it by its id.

### Everyone with Write shares one draft, and nobody overwrites what they have not seen

There is one draft per announcement, not one per person. `version` counts every change to what an
announcement says: a save that changes something, a publication, a discard. Each of them names the version
it started from. When that is not the latest, nothing is written and the answer is a `409` with the
announcement as it is now, so the person can take the newer words or put theirs on top of them. Calendar
follows the same rule.

Marking a draft ready, taking an announcement down, and putting it back change nothing it says. They do
not touch `version`, and asking twice does the same as asking once.

Someone starting an announcement chooses its id, so a request repeated after a lost answer makes one
announcement and not two.

### Dates are days on the church's calendar

*Show from* and *Until* are stored as days (`date`), not instants, and *Until* includes the whole of its
day. What is scheduled, current or past is worked out from the church's day whenever someone asks. No job
moves an announcement from one to the next, so there is nothing to miss while a server is off.

The church's day needs its time zone, which is this module's own setting until Ekklesia has one for the
whole installation ([Ekklesia #338](https://github.com/ZayinSoftware/Ekklesia/issues/338)). It has the
same key, format and default as Signage's. A name that is not a time zone does not stop the module: it
uses the default and says so in the list, where the page can show it.

### Three permissions, each including the one before

| Permission | Allows |
| --- | --- |
| `announcements.read` | See current, scheduled and past announcements. |
| `announcements.write` | See and write drafts, including changes to a published announcement. |
| `announcements.publish` | Publish and schedule, publish changes, take down, put back. |

A writer who may not publish marks a draft ready. Someone with only `announcements.read` is not told that
a draft or unpublished changes exist: a draft is "not found", and an announcement's `work` is `null`.

### No account is stored

The module does not record who wrote or published something, so it holds nothing about a person that would
have to be exported or erased.

## Consequences

- An announcement that ran is kept. It can be put back with new dates, or copied.
- Replaced revisions stay in the database. Nothing shows them yet.
- Two people cannot work on separate drafts of one announcement. The second is told, and chooses.
- Changing the time zone moves when every announcement starts and ends, because the days stay the same.
