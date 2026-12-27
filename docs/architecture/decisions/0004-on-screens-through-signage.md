# 0004: On screens, through Signage

- Status: Accepted
- Date: 2026-12-26

## Context

Signage decides when something is on a screen, and other modules decide what. Its
[provider contract](https://github.com/ZayinSoftware/Signage/blob/main/docs/provider-contract.md) says how
the two talk. Staff add announcements to a timeline once. After that, what is current takes its turn, and
nobody opens Signage to change one.

## Decision

### Signage is optional

Announcements starts and works without Signage, so a church can install either first. Where nothing shows
announcements yet, the list says so, and what to do about it.

### One rotation, in which every current announcement gets one turn a round

A timeline can be given one thing: all current announcements. The order is the list's, which is the order
they were started in. A single announcement cannot be put on a timeline. It would stay there after its last
day with nothing to show, and someone would have to come back to Signage to remove it.

The place in a round is kept per rotation and per group of screens, in this module's own table. Two groups
that play one timeline each come past everything. It is kept as a position and not as the announcement that
was there, so the round goes on when that one is taken down. A row is a few words long and is never
removed. Signage does not say when a timeline is deleted, and a rotation that comes back goes on where it was.

### What is current is worked out when Signage asks

There is no timer here either. The church's day decides, as it does in the list
([0001](0001-one-shared-draft-and-calendar-days.md)). A slide also carries the moment its last day ends, so
a screen without a network stops showing it by itself.

Signage hears when an announcement is published, taken down or put back. New words change the slide that is
on. One that was taken down stays until the next change of slide.

### The screen gets the same drawing, and its typeface with it

The slide on a screen is the component the editor shows ([0002](0002-one-slide-drawing-and-saving-as-you-type.md)).
The Dashboard has Roboto and a screen's page has no typeface at all, so the slide brings Roboto in its own
file. It needs nothing from a network.

It takes the whole screen, whatever its shape. On an upright one the picture is above the words, and the
words are larger than its width alone would make them. A picture that fills the screen often has words in
it. A screen of the editor's shape cuts off what the editor does, which whoever chose the picture saw. Any
other screen shows all of it.

A screen keeps what it has shown, so the slide may be handed words that another version of this module
wrote. It shows the parts it knows.

### Signage fetches the picture, and the words are there without it

A slide names its picture, with its size, and Signage asks for an address when a screen has to fetch it. The
picture's id is also its revision, because its files never change ([0003](0003-pictures.md)): a screen fetches
each one once and has it without a network.

Signage gets an address for a picture that was published with that announcement, also after it was taken down
or replaced, because screens still ask then. It gets none for a picture that is only in a draft.

The words are always in the slide, also when the picture is meant to fill the screen. They have the slide to
themselves while a screen does not have the picture, and in a Signage before version 1.1.0 of the contract,
which knows no pictures.

## Consequences

- Pictures, and the names staff see in Signage, need version 1.1.0 of the contract
  ([Signage #31](https://github.com/ZayinSoftware/Signage/issues/31)).
- A screen without a network can bring back an announcement that was taken down while another one was on,
  until Signage asks about those too ([Signage #40](https://github.com/ZayinSoftware/Signage/issues/40)).
- Another typeface in the Dashboard would make the editor and the screens differ until this one follows.
- The slide's file is about 100 KB larger for its fonts.
