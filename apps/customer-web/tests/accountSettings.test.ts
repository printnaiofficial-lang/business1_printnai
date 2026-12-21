import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { build, type Plugin } from "esbuild";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

type HookHarness = {
    beginRender(): void;
    runEffects(): void;
};

type RenderedElement = {
    type: unknown;
    props: Record<string, unknown>;
};

type AccountSettingsComponent = () => unknown;

type FetchRecord = {
    url: string;
    method: string;
    authorization: string | null;
    body: BodyInit | null | undefined;
};

type BrowserStorage = {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
};

const accountSettingsSource = fileURLToPath(
    new URL("../src/components/AccountSettings.tsx", import.meta.url)
);
const apiBaseUrl = "https://api.example.test";
let harnessSequence = 0;

function findElement(
    value: unknown,
    predicate: (element: RenderedElement) => boolean
): RenderedElement | undefined {
    if (Array.isArray(value)) {
        for (const child of value) {
            const found = findElement(child, predicate);
            if (found) return found;
        }
        return undefined;
    }

    if (
        typeof value !== "object" ||
        value === null ||
        !("type" in value) ||
        !("props" in value)
    ) {
        return undefined;
    }

    const element = value as RenderedElement;
    if (predicate(element)) return element;
    return findElement(element.props.children, predicate);
}

function resolveComponents(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(resolveComponents);
    if (
        typeof value !== "object" ||
        value === null ||
        !("type" in value) ||
        !("props" in value)
    ) {
        return value;
    }

    const element = value as RenderedElement;
    if (typeof element.type === "function") {
        const component = element.type as (
            props: Record<string, unknown>
        ) => unknown;
        return resolveComponents(component(element.props));
    }

    return {
        ...element,
        props: {
            ...element.props,
            children: resolveComponents(element.props.children),
        },
    };
}

function getText(value: unknown): string {
    if (typeof value === "string" || typeof value === "number") {
        return String(value);
    }
    if (Array.isArray(value)) return value.map(getText).join("");
    if (
        typeof value === "object" &&
        value !== null &&
        "props" in value
    ) {
        return getText((value as RenderedElement).props.children);
    }
    return "";
}

function createTestPlugin(harnessKey: string): Plugin {
    return {
        name: "customer-account-settings-test-mocks",
        setup(buildContext) {
            buildContext.onResolve({ filter: /^react$/ }, () => ({
                path: "react",
                namespace: "account-settings-test",
            }));
            buildContext.onResolve(
                { filter: /^react\/jsx-runtime$/ },
                () => ({
                    path: "jsx-runtime",
                    namespace: "account-settings-test",
                })
            );
            buildContext.onResolve(
                { filter: /^@react-oauth\/google$/ },
                () => ({
                    path: "google-oauth",
                    namespace: "account-settings-test",
                })
            );
            buildContext.onLoad(
                { filter: /.*/, namespace: "account-settings-test" },
                ({ path }) => {
                    if (path === "react") {
                        return {
                            loader: "js",
                            contents: `
                                const states = [];
                                let cursor = 0;
                                const effects = [];
                                globalThis[${JSON.stringify(harnessKey)}] = {
                                    beginRender() { cursor = 0; },
                                    runEffects() {
                                        for (const effect of effects.splice(0)) effect();
                                    },
                                };
                                export function useState(initial) {
                                    const index = cursor++;
                                    if (!(index in states)) states[index] = initial;
                                    return [
                                        states[index],
                                        (next) => {
                                            states[index] = typeof next === "function"
                                                ? next(states[index])
                                                : next;
                                        },
                                    ];
                                }
                                export function useEffect(effect) {
                                    const index = cursor++;
                                    if (index >= effects.length) effects.push(effect);
                                }
                                export function useRef(initial) {
                                    const index = cursor++;
                                    if (!(index in states)) states[index] = { current: initial };
                                    return states[index];
                                }
                            `,
                        };
                    }
                    if (path === "jsx-runtime") {
                        return {
                            loader: "js",
                            contents: `
                                export const Fragment = Symbol.for("react.fragment");
                                export function jsx(type, props) {
                                    return { type, props: props || {} };
                                }
                                export const jsxs = jsx;
                            `,
                        };
                    }
                    return {
                        loader: "js",
                        contents: `
                            import { jsx } from "react/jsx-runtime";
                            export function GoogleLogin(props) {
                                return jsx("button", {
                                    type: "button",
                                    "aria-label": "Continue with Google",
                                    ...props,
                                });
                            }
                        `,
                    };
                }
            );
        },
    };
}

async function loadAccountSettings(): Promise<{
    AccountSettings: AccountSettingsComponent;
    harness: HookHarness;
}> {
    const harnessKey = `__customerAccountSettingsHarness${harnessSequence++}`;
    const result = await build({
        absWorkingDir: process.cwd(),
        entryPoints: [accountSettingsSource],
        bundle: true,
        write: false,
        format: "esm",
        platform: "node",
        target: "node22",
        jsx: "automatic",
        define: {
            "import.meta.env": JSON.stringify({
                VITE_API_BASE_URL: apiBaseUrl,
                VITE_GOOGLE_CLIENT_ID: "test-google-client-id",
            }),
        },
        plugins: [createTestPlugin(harnessKey)],
    });

    const output = result.outputFiles[0]?.text;
    assert.ok(output);
    const loaded = await import(
        `data:text/javascript;base64,${Buffer.from(output).toString("base64")}`
    );
    const globalWithHarness = globalThis as typeof globalThis & {
        [key: string]: unknown;
    };
    const harness = globalWithHarness[harnessKey] as HookHarness | undefined;
    assert.ok(harness);
    return {
        AccountSettings: loaded.default as AccountSettingsComponent,
        harness,
    };
}

function mountAccountSettings(
    AccountSettings: AccountSettingsComponent,
    harness: HookHarness
): { render(): unknown } {
    harness.beginRender();
    AccountSettings();
    harness.runEffects();
    return {
        render() {
            harness.beginRender();
            return resolveComponents(AccountSettings());
        },
    };
}

async function withBrowserGlobals(
    run: (
        requests: FetchRecord[],
        storage: BrowserStorage
    ) => Promise<void>,
    respond: (request: FetchRecord) => Promise<Response>
): Promise<void> {
    const originalFetch = globalThis.fetch;
    const originalStorage = Object.getOwnPropertyDescriptor(
        globalThis,
        "localStorage"
    );
    const values = new Map<string, string>();
    const storage: BrowserStorage = {
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: (key) => values.delete(key),
    };
    const requests: FetchRecord[] = [];
    Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: storage,
    });
    globalThis.fetch = async (input, init) => {
        const request = {
            url: String(input),
            method: init?.method ?? "GET",
            authorization: new Headers(init?.headers).get("Authorization"),
            body: init?.body,
        };
        requests.push(request);
        return respond(request);
    };

    try {
        await run(requests, storage);
    } finally {
        globalThis.fetch = originalFetch;
        if (originalStorage) {
            Object.defineProperty(globalThis, "localStorage", originalStorage);
        } else {
            Reflect.deleteProperty(globalThis, "localStorage");
        }
    }
}

async function flushEffects(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

test("unlinked Customer sees the Link Google Account action", async () => {
    await withBrowserGlobals(
        async (_requests, storage) => {
            storage.setItem("printnai_token", "customer-session-token");
            const { AccountSettings, harness } = await loadAccountSettings();
            const mounted = mountAccountSettings(AccountSettings, harness);
            await flushEffects();

            const tree = mounted.render();
            assert.match(getText(tree), /Google account is not linked/i);
            assert.ok(
                findElement(
                    tree,
                    (element) => getText(element) === "Link Google Account"
                )
            );
        },
        async () =>
            Response.json({
                success: true,
                user: { role: "customer", googleLinked: false },
            })
    );
});

test("linked status is restored from the authenticated account after refresh", async () => {
    await withBrowserGlobals(
        async (requests, storage) => {
            storage.setItem("printnai_token", "customer-session-token");
            const { AccountSettings, harness } = await loadAccountSettings();
            const mounted = mountAccountSettings(AccountSettings, harness);
            await flushEffects();

            const tree = mounted.render();
            assert.match(getText(tree), /Google account linked/i);
            assert.equal(
                findElement(
                    tree,
                    (element) => getText(element) === "Link Google Account"
                ),
                undefined
            );
            assert.equal(requests.length, 1);
            assert.equal(requests[0].method, "GET");
            assert.equal(requests[0].authorization, "Bearer customer-session-token");
        },
        async () =>
            Response.json({
                success: true,
                user: { role: "customer", googleLinked: true },
            })
    );
});

test("successful Google linking updates status and preserves the existing session", async () => {
    await withBrowserGlobals(
        async (requests, storage) => {
            storage.setItem("printnai_token", "customer-session-token");
            const { AccountSettings, harness } = await loadAccountSettings();
            const mounted = mountAccountSettings(AccountSettings, harness);
            await flushEffects();

            const linkButton = findElement(
                mounted.render(),
                (element) => getText(element) === "Link Google Account"
            );
            assert.ok(linkButton);
            (linkButton.props.onClick as () => void)();

            const googleButton = findElement(
                mounted.render(),
                (element) =>
                    element.type === "button" &&
                    element.props["aria-label"] === "Continue with Google"
            );
            assert.ok(googleButton);
            await (
                googleButton.props.onSuccess as (
                    response: { credential: string }
                ) => Promise<void>
            )({ credential: "synthetic-google-id-token" });

            const tree = mounted.render();
            assert.match(getText(tree), /Google account linked/i);
            assert.match(getText(tree), /successfully linked/i);
            assert.equal(storage.getItem("printnai_token"), "customer-session-token");
            assert.equal(requests.length, 2);
            assert.equal(requests[1].method, "POST");
            assert.equal(
                requests[1].url,
                `${apiBaseUrl}/api/auth/google/customer/link`
            );
            assert.equal(
                requests[1].authorization,
                "Bearer customer-session-token"
            );
            assert.deepEqual(JSON.parse(String(requests[1].body)), {
                credential: "synthetic-google-id-token",
            });
        },
        async (request) => {
            if (request.method === "GET") {
                return Response.json({
                    success: true,
                    user: { role: "customer", googleLinked: false },
                });
            }
            return Response.json({ success: true, googleLinked: true });
        }
    );
});

test("failed Google linking displays a safe error and preserves the session", async () => {
    await withBrowserGlobals(
        async (requests, storage) => {
            storage.setItem("printnai_token", "customer-session-token");
            const { AccountSettings, harness } = await loadAccountSettings();
            const mounted = mountAccountSettings(AccountSettings, harness);
            await flushEffects();
            const linkButton = findElement(
                mounted.render(),
                (element) => getText(element) === "Link Google Account"
            );
            assert.ok(linkButton);
            (linkButton.props.onClick as () => void)();

            const googleButton = findElement(
                mounted.render(),
                (element) =>
                    element.type === "button" &&
                    element.props["aria-label"] === "Continue with Google"
            );
            assert.ok(googleButton);
            await (
                googleButton.props.onSuccess as (
                    response: { credential: string }
                ) => Promise<void>
            )({ credential: "synthetic-google-id-token" });

            const tree = mounted.render();
            assert.match(getText(tree), /could not be linked/i);
            assert.doesNotMatch(getText(tree), /other-account@example\.com/);
            assert.equal(storage.getItem("printnai_token"), "customer-session-token");
            assert.equal(requests.length, 2);
        },
        async (request) => {
            if (request.method === "GET") {
                return Response.json({
                    success: true,
                    user: { role: "customer", googleLinked: false },
                });
            }
            return Response.json(
                {
                    success: false,
                    message: "This Google account cannot be linked.",
                    email: "other-account@example.com",
                },
                { status: 409 }
            );
        }
    );
});
