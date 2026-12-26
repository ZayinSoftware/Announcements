# 0003: Pictures

- Status: Accepted
- Date: 2026-12-26

## Context

An announcement can have a picture: beside its words, or filling the whole screen. People upload what they
have: a phone's photo, sideways and with its location in it, or a poster someone made. Screens and the
list need something smaller. The files are in the storage Ekklesia hands the module, and storage and the
database cannot change together in one step.

## Decision

### Three files, which never change

A picture is the file as it was uploaded, a copy large enough to fill a screen, and a small one for the
list. The copies are WebP, turned the right way up, with nothing else from the file: not where a photo was
taken, not by which phone. Only the copies are ever shown. The original stays for whatever a later version
wants to make of it.

What a file is comes from its bytes. Only JPEG, PNG and WebP reach the decoder, up to 25 MB and 50 million
pixels, which is a phone's largest photo. A moving picture becomes its first moment.

Another picture is another id. So an address that holds the id always leads to the same bytes, and what an
announcement showed when it was published is still what it shows.

### The announcement says where its picture is

Every answer that has an announcement in it also has the addresses of its pictures. They are Ekklesia's:
short-lived, and opened without signing in. Someone who may not see drafts gets none for a draft's
picture. The page keeps an address for as long as it works, so saving words does not load the picture
again.

### Nothing is left behind, and nobody's picture disappears

The database row comes before the files and goes after them, so no file is ever there that the module does
not know of. A picture no announcement has is kept for a week after it was uploaded or let go of, which
covers changing one's mind and undoing. Then a later upload clears it away. There is no timer: a module
has none to rely on.

A deleted file does not come back, whatever the database does next. So the row says that a picture is being
deleted before its first file goes, and says so until the last one has gone. An announcement can only be given
a picture that has all its files. Whether anyone has it, and since when not, is asked again while its row
is locked.

What was published once keeps its picture, like its words.

## Consequences

- The package is built for one platform, Linux on x86-64 with glibc, because the library that makes the
  copies (sharp) has native code. Offering it to the public needs that code's source beside it, which
  Ekklesia's `ekklesia-corresponding-source` makes. That is for the release workflow.
- An installation without storage cannot run Announcements. Ekklesia says so instead of starting it.
- Where nobody uploads any more, the last unused pictures stay.
- A picture is cut to its place on the slide. Which part shows cannot be chosen yet.
