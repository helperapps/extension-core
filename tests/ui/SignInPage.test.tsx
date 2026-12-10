import { GlobalRegistrator } from "@happy-dom/global-registrator";
if (!globalThis.document) GlobalRegistrator.register();
import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ProviderId } from "../../src/cloud/provider";
import { SignInPage } from "../../src/ui/SignInPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => { act(() => root?.unmount()); root = undefined; document.body.innerHTML = ""; });

type Account = { email: string | null; name: string | null } | null;

/** A sign-in the test answers by hand: `answer(account)` or `fail(error)`. */
function pending() {
  let answer!: (a: Account) => void;
  let fail!: (e: unknown) => void;
  const calls: ProviderId[] = [];
  const signIn = (p: ProviderId) => { calls.push(p); return new Promise<Account>((res, rej) => { answer = res; fail = rej; }); };
  return { signIn, calls, answer: (a: Account) => act(async () => answer(a)), fail: (e: unknown) => act(async () => fail(e)) };
}

async function render(props: { providers: ProviderId[]; signIn: (p: ProviderId) => Promise<Account>; onDone?: () => void }) {
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () => root!.render(<SignInPage appName="Tippani" lead="Sync your highlights." links={{ terms: "https://t", privacy: "https://p" }} doneAfterMs={0} {...props} />));
  return el;
}
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent === text)!;
const click = (b: HTMLElement) => act(async () => b.click());

test("shows the app's name and only the providers this build has", async () => {
  const el = await render({ providers: ["google"], signIn: pending().signIn });
  expect(el.querySelector("h1")?.textContent).toBe("Sign in to Tippani");
  expect([...el.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Sign in with Google"]);
  expect(el.textContent).toContain("Tippani gets your name and email address, nothing else.");
});

test("a sign-in that works: waiting, then signed in, then done", async () => {
  const s = pending();
  let done = 0;
  const el = await render({ providers: ["google", "microsoft"], signIn: s.signIn, onDone: () => done++ });
  await click(button(el, "Sign in with Microsoft"));
  expect(s.calls).toEqual(["microsoft"]);
  expect(el.querySelector("h1")?.textContent).toBe("Finish in the Microsoft window");
  expect(el.querySelector('[role="status"]')).not.toBeNull();
  await s.answer({ email: "ada@example.com", name: "Ada" });
  expect(el.querySelector("h1")?.textContent).toBe("You’re signed in");
  expect(el.textContent).toContain("ada@example.com");
  await act(() => new Promise((r) => setTimeout(r, 5)));
  expect(done).toBe(1);
});

test("didn't finish (null or an error): back to the buttons, saying why", async () => {
  const s = pending();
  const el = await render({ providers: ["google", "microsoft"], signIn: s.signIn });
  await click(button(el, "Sign in with Google"));
  await s.answer(null);
  expect(el.querySelector('[role="alert"]')?.textContent).toContain("The Google window was closed, or you’re offline.");
  await click(button(el, "Sign in with Google"));
  await s.fail(new Error("offline"));
  expect(el.querySelector('[role="alert"]')).not.toBeNull();
  expect(button(el, "Sign in with Microsoft")).toBeDefined();
});

test("Cancel goes back to the buttons and ignores that try's late answer", async () => {
  const s = pending();
  let done = 0;
  const el = await render({ providers: ["google"], signIn: s.signIn, onDone: () => done++ });
  await click(button(el, "Sign in with Google"));
  await click(button(el, "Cancel"));
  expect(el.querySelector("h1")?.textContent).toBe("Sign in to Tippani");
  await s.answer({ email: "late@example.com", name: null });
  expect(el.querySelector("h1")?.textContent).toBe("Sign in to Tippani");
  expect(el.querySelector('[role="alert"]')).toBeNull();
  expect(done).toBe(0);
});
