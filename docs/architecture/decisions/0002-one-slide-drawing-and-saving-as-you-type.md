# 0002: One slide drawing, and saving as you type

- Status: Accepted
- Date: 2026-12-26

## Context

The page has two screens: a list, and one announcement to write in. Whoever writes should see what a
screen will show, should never lose words, and should be able to send someone a link to one announcement.
The Dashboard gives a module its place in the sidebar and in the address bar, with rules of its own.

## Decision

### One component draws the slide

The list, the editor and, later, the screens draw an announcement with the same `Slide`. Its sizes are
shares of its own width, so it is the same picture on a card and on a wall. Words that would not fit get
smaller until they do. The QR code does not shrink with them, because a phone has to read it from across
a room.

The slide's colours are written in its own stylesheet. They are content, like a poster's, and follow
neither the page's light and dark mode nor its design tokens. Everything around the slide does.

### Words are saved as they are typed, by the module and not by the editor

There is no Save button. A `Draft` holds one announcement's words, saves them after a short pause, one
request at a time, and each names the version it started from (0001). It outlives the editor on screen, so
leaving the page, or losing the connection, does not drop what was typed: it tries again until the words
are stored, and the list says which are not.

Publishing, discarding and the like take their turn with the saves. What is typed while one of them is
under way is saved on top of its answer.

When a request is refused because the announcement changed, the person is asked only if someone else's words
would be lost. If the newer version says what they started from, or what they sent, saving goes on.

### Undo in place of "are you sure?"

Discarding a draft or taking an announcement down happens at once and can be undone where it happened.

### Addresses

| Address | Screen |
| --- | --- |
| `/announcements` | The list |
| `/announcements/items/<id>` | One announcement |
| `/announcements/items/new/<id>` | One that is being started, which may not be stored yet |
| `/announcements/items` | Starts a new one: goes to the address above with a fresh id |

A host opens an address beneath a module only when it lies on a page the manifest declares, and it lists
every declared page in the sidebar ([Ekklesia #340](https://github.com/ZayinSoftware/Ekklesia/issues/340)).
So there is one declared page, `items`, and since the sidebar shows it, it does something useful there.

A new announcement has its address before anything is written, and keeps it. Changing it at the first save
would take the focus from the field being typed in
([Ekklesia #372](https://github.com/ZayinSoftware/Ekklesia/issues/372)).

## Consequences

- Someone who may only read also sees "Write" in the sidebar. It brings them to the list.
- An announcement can have two addresses. Both lead to the same one.
- Words typed without a connection are lost if the browser is closed before it comes back.
