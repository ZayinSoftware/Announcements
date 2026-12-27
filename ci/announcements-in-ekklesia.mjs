// Announcements' own checks inside a real Ekklesia, in a real browser. ci/integration.sh adds them to
// the end of Ekklesia's browser test, which runs once when the module is installed and again after each
// thing that must not lose its data: a restart, new containers, disabling, and a reinstallation.
//
//   node ci/announcements-in-ekklesia.mjs
//
// The first time there is no announcement, and one is written in the editor, given a picture, and
// published. Every time after that it must still be there, word for word, and its picture must still
// load from the installation's own storage. An empty list can't pass for a kept one.
//
// It uses only Node.js's own fetch and WebSocket, because it runs inside the platform's image. Nothing
// it prints carries a credential, a cookie, or a response.

const required = (name) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required.`);
  }
  return value;
};

const api = `https://${required("SMOKE_HOSTNAME")}/api/v1/modules/announcements`;
const dashboard = `https://${required("SMOKE_DASHBOARD_HOSTNAME")}`;
const devtools = required("SMOKE_CDP_ADDRESS");
const TIMEOUT_MS = 20_000;
const TITLE = "Community lunch";
const MESSAGE = "Sunday after the service.\nEveryone is welcome.";
const COMPUTER = { deviceScaleFactor: 1, height: 900, mobile: false, width: 1440 };
const PHONE = { deviceScaleFactor: 2, height: 844, mobile: true, width: 390 };

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(condition, description) {
  console.log(`${condition ? "ok  " : "FAIL"} announcements: ${description}`);
  if (!condition) {
    process.exit(1);
  }
}

/** One page of its own, signed in to nothing, and the commands sent to it. */
async function openPage() {
  const answer = await fetch(`http://${devtools}/json/version`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const { webSocketDebuggerUrl } = await answer.json();
  // Chromium names its socket after the host it was asked on.
  const socket = new WebSocket(webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/u, `ws://${devtools}`));
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("DevTools did not answer.")), {
      once: true,
    });
  });
  const waiting = new Map();
  socket.addEventListener("message", ({ data }) => {
    const { error, id, result } = JSON.parse(String(data));
    const command = waiting.get(id);
    waiting.delete(id);
    if (error === undefined) {
      command?.resolve(result);
    } else {
      command?.reject(new Error(`DevTools ${command.method} failed.`));
    }
  });
  let sent = 0;
  const command = (method, params, sessionId) =>
    new Promise((resolve, reject) => {
      sent += 1;
      waiting.set(sent, { method, reject, resolve });
      socket.send(JSON.stringify({ id: sent, method, params, sessionId }));
    });
  const { browserContextId } = await command("Target.createBrowserContext", {});
  const { targetId } = await command("Target.createTarget", {
    browserContextId,
    url: "about:blank",
  });
  const { sessionId } = await command("Target.attachToTarget", { flatten: true, targetId });
  return {
    close: async () => {
      await command("Target.disposeBrowserContext", { browserContextId });
      socket.close();
    },
    send: (method, params = {}) => command(method, params, sessionId),
  };
}

const page = await openPage();

async function evaluate(expression) {
  const { exceptionDetails, result } = await page.send("Runtime.evaluate", {
    awaitPromise: true,
    expression,
    returnByValue: true,
  });
  if (exceptionDetails !== undefined) {
    throw new Error("A page expression threw.");
  }
  return result.value;
}

async function until(expression, description) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await evaluate(`Boolean(${expression})`).catch(() => false)) {
      return;
    }
    await pause(100);
  }
  check(false, `${description}, within ${TIMEOUT_MS / 1000} seconds`);
}

/** The module's own part of the page: the host mounts a module in a shadow root. */
const MODULE = `[...document.querySelectorAll("*")].find((one) => one.shadowRoot?.querySelector("[class*='announcements-']"))?.shadowRoot`;
const find = (selector) => `${MODULE}?.querySelector(${JSON.stringify(selector)})`;
/** A button someone can see and press, by its words. */
const button = (words) =>
  `[...(${MODULE}?.querySelectorAll("button:enabled") ?? [])].find((one) => one.textContent.trim() === ${JSON.stringify(words)} && one.checkVisibility())`;
/** The announcement in a section of the list. Its picture counts once the browser has drawn it. */
const listed = (section) =>
  `[...(${MODULE}?.querySelectorAll(".announcements-section") ?? [])].some((one) =>
    one.querySelector("h2")?.textContent.startsWith(${JSON.stringify(section)}) &&
    [...one.querySelectorAll(".announcements-card")].some((card) =>
      card.textContent.includes(${JSON.stringify(TITLE)}) &&
      card.querySelector("img")?.naturalWidth > 0))`;

const goTo = (path) => page.send("Page.navigate", { url: `${dashboard}${path}` });

async function press(words) {
  await until(button(words), `"${words}" can be pressed`);
  await evaluate(`${button(words)}.click()`);
}

async function type(selector, text) {
  await until(find(selector), `${selector} shows`);
  await evaluate(`${find(selector)}.focus()`);
  await page.send("Input.insertText", { text });
}

async function resize(size, scheme) {
  await page.send("Emulation.setDeviceMetricsOverride", size);
  await page.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: scheme }],
  });
}

/** What the module's own API says there is under this title. */
async function announcementsKept() {
  const { announcements } = await evaluate(
    `fetch(${JSON.stringify(`${api}/items`)}, { credentials: "include" }).then((answer) => answer.json())`,
  );
  return announcements.filter(({ published, work }) =>
    [published?.title, work?.draft?.title].includes(TITLE),
  );
}

async function signIn() {
  await goTo("/");
  await until(`document.querySelector('[data-testid="login-email"]')`, "the sign-in form shows");
  for (const [field, value] of [
    ["login-email", required("SMOKE_OWNER_EMAIL")],
    ["login-password", required("SMOKE_OWNER_PASSWORD")],
  ]) {
    await evaluate(`document.querySelector('[data-testid="${field}"]').focus()`);
    await page.send("Input.insertText", { text: value });
  }
  const enter = { code: "Enter", key: "Enter", text: "\r", windowsVirtualKeyCode: 13 };
  await page.send("Input.dispatchKeyEvent", { ...enter, type: "keyDown" });
  await page.send("Input.dispatchKeyEvent", { ...enter, type: "keyUp" });
  await until(`document.querySelector('[data-testid="host-shell"]')`, "the owner signs in");
}

/** Gives the page's own file input a photo, the way the browser does when someone chooses one. */
async function choosePicture() {
  await evaluate(`(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { height: 900, width: 1600 });
    const drawing = canvas.getContext("2d");
    const colours = drawing.createLinearGradient(0, 0, 1600, 900);
    colours.addColorStop(0, "teal");
    colours.addColorStop(1, "gold");
    drawing.fillStyle = colours;
    drawing.fillRect(0, 0, 1600, 900);
    const photo = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg"));
    const chosen = new DataTransfer();
    chosen.items.add(new File([photo], "lunch.jpg", { type: "image/jpeg" }));
    const input = ${find('input[name="picture"]')};
    input.files = chosen.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
}

/** Starts at "Write" in the sidebar, which gives a new announcement its own address. */
async function writeAnnouncement() {
  await goTo("/announcements");
  const write = `document.querySelector('[data-testid="select-announcements-items"]')`;
  await until(write, "the sidebar shows Write");
  await evaluate(`${write}.click()`);
  await type('[name="title"]', TITLE);
  await type('[name="message"]', MESSAGE);
  await choosePicture();
  await until(
    `${find(".announcements-picture__tile img")}?.naturalWidth > 0`,
    "the picture is stored, and shows from storage",
  );
  await until(`${find(".announcements-saving")}?.textContent === "Saved"`, "the draft is saved");
  await page.send("Page.reload");
  await until(
    `performance.getEntriesByType("navigation")[0].type === "reload" &&
      ${find('[name="title"]')}?.value === ${JSON.stringify(TITLE)}`,
    "a refresh comes back to the same draft",
  );
  await press("Publish");
  await until(
    `${find(".announcements-state")}?.textContent.includes("Current")`,
    "it is published, and current",
  );
}

await page.send("Page.enable");
await page.send("Runtime.enable");
await resize(COMPUTER, "light");
await signIn();

const isFirst = (await announcementsKept()).length === 0;
if (isFirst) {
  await writeAnnouncement();
}

const kept = await announcementsKept();
const [only] = kept;
check(
  kept.length === 1 &&
    only.status === "current" &&
    only.published.title === TITLE &&
    only.published.message === MESSAGE &&
    only.work.draft === null &&
    only.pictures.length === 1 &&
    only.pictures[0].id === only.published.pictureId,
  "there is one announcement, published word for word, with its picture",
);

for (const [size, scheme, name] of [
  [COMPUTER, "light", "a computer"],
  [PHONE, "dark", "a phone in the dark"],
]) {
  await resize(size, scheme);
  await goTo("/announcements");
  await until(listed("Current"), `it is listed as current, with its picture, on ${name}`);
  check(
    await evaluate("document.documentElement.scrollWidth <= innerWidth"),
    `nothing runs off the side on ${name}`,
  );
}

await page.close();
console.log(
  isFirst
    ? "ok   announcements: WRITTEN, given a picture, and published"
    : "ok   announcements: KEPT, with its words and its picture",
);
