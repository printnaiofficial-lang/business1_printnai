import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { build, type Plugin } from "esbuild";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

type HookHarness = {
    beginRender(): void;
    runEffects(): void;
};

type LoginComponent = (props: {
    onAuthenticated?: () => void;
}) => unknown;

type RenderedElement = {
    type: unknown;
    props: Record<string, unknown>;
};

type FetchRecord = {
    url: string;
    method: string;
    body: BodyInit | null | undefined;
};

const loginSource = fileURLToPath(
    new URL("../src/Login.tsx", import.meta.url)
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
    if (Array.isArray(value)) {
        return value.map(resolveComponents);
    }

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
    if (Array.isArray(value)) {
        return value.map(getText).join("");
    }
    if (
        typeof value === "object" &&
        value !== null &&
        "props" in value
    ) {
        return getText((value as RenderedElement).props.children);
    }
    return "";
}

function isGoogleButton(element: RenderedElement): boolean {
    return (
        element.type === "button" &&
        element.props["aria-label"] === "Continue with Google"
    );
}

function createGoogleTestPlugin(harnessKey: string): Plugin {
    return {
        name: "customer-google-sign-in-test-mocks",
        setup(buildContext) {
            buildContext.onResolve({ filter: /^react$/ }, () => ({
                path: "react",
                namespace: "google-test",
            }));
            buildContext.onResolve(
                { filter: /^react\/jsx-runtime$/ },
                () => ({
                    path: "jsx-runtime",
                    namespace: "google-test",
                })
            );
            buildContext.onResolve(
                { filter: /^@react-oauth\/google$/ },
                () => ({
                    path: "google-oauth",
                    namespace: "google-test",
                })
            );
            buildContext.onLoad(
                { filter: /.*/, namespace: "google-test" },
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
                                    effects.push(effect);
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

async function loadLogin(clientId: string): Promise<{
    Login: LoginComponent;
    harness: HookHarness;
}> {
    const harnessKey = `__customerGoogleHarness${harnessSequence++}`;
    const result = await build({
        absWorkingDir: process.cwd(),
        entryPoints: [loginSource],
        bundle: true,
        write: false,
        format: "esm",
        platform: "node",
        target: "node22",
        jsx: "automatic",
        define: {
            "import.meta.env": JSON.stringify({
                VITE_API_BASE_URL: apiBaseUrl,
                VITE_GOOGLE_CLIENT_ID: clientId,
            }),
        },
        plugins: [createGoogleTestPlugin(harnessKey)],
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
        Login: loaded.default as LoginComponent,
        harness,
    };
}

function mountLogin(Login: LoginComponent, harness: HookHarness): {
    render(): unknown;
    tree: unknown;
} {
    const props = { onAuthenticated: () => undefined };
    harness.beginRender();
    Login(props);
    harness.runEffects();

    return {
        render() {
            harness.beginRender();
            return resolveComponents(Login(props));
        },
        tree: (() => {
            harness.beginRender();
            return resolveComponents(Login(props));
        })(),
    };
}

async function withBrowserGlobals(
    run: (requests: FetchRecord[]) => Promise<void>,
    respond: () => Promise<Response>
): Promise<void> {
    const originalFetch = globalThis.fetch;
    const originalStorage = Object.getOwnPropertyDescriptor(
        globalThis,
        "localStorage"
    );
    const values = new Map<string, string>();
    const requests: FetchRecord[] = [];
    Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => values.set(key, value),
            removeItem: (key: string) => values.delete(key),
        },
    });
    globalThis.fetch = async (input, init) => {
        requests.push({
            url: String(input),
            method: init?.method ?? "GET",
            body: init?.body,
        });
        return respond();
    };

    try {
        await run(requests);
    } finally {
        globalThis.fetch = originalFetch;
        if (originalStorage) {
            Object.defineProperty(globalThis, "localStorage", originalStorage);
        } else {
            Reflect.deleteProperty(globalThis, "localStorage");
        }
    }
}

test("Google button is rendered only when VITE_GOOGLE_CLIENT_ID is configured", async () => {
    await withBrowserGlobals(
        async () => {
            const configured = await loadLogin("test-client-id");
            const configuredTree = mountLogin(
                configured.Login,
                configured.harness
            ).tree;
            assert.ok(findElement(configuredTree, isGoogleButton));

            const missing = await loadLogin("");
            const missingTree = mountLogin(
                missing.Login,
                missing.harness
            ).tree;
            assert.equal(findElement(missingTree, isGoogleButton), undefined);
            assert.match(
                getText(missingTree),
                /Google sign-in is unavailable/
            );
        },
        async () => Response.json({})
    );
});

test("Google credential response calls the Customer endpoint without password login", async () => {
    await withBrowserGlobals(
        async (requests) => {
            const { Login, harness } = await loadLogin("test-client-id");
            const mounted = mountLogin(Login, harness);
            const googleButton = findElement(mounted.tree, isGoogleButton);
            assert.ok(googleButton);

            const onSuccess = googleButton.props.onSuccess as (
                response: { credential: string }
            ) => Promise<void>;
            await onSuccess({ credential: "synthetic-google-id-token" });

            assert.equal(requests.length, 1);
            assert.equal(
                requests[0].url,
                `${apiBaseUrl}/api/auth/google/customer`
            );
            assert.equal(requests[0].method, "POST");
            assert.deepEqual(JSON.parse(String(requests[0].body)), {
                credential: "synthetic-google-id-token",
            });
            assert.doesNotMatch(requests[0].url, /\/auth\/login$/);

            const successTree = mounted.render();
            assert.match(getText(successTree), /Google sign-in successful/);
        },
        async () =>
            Response.json({
                success: true,
                token: "synthetic-customer-jwt",
                user: { role: "customer" },
            })
    );
});

test("failed Google authentication displays the API error", async () => {
    await withBrowserGlobals(
        async (requests) => {
            const { Login, harness } = await loadLogin("test-client-id");
            const mounted = mountLogin(Login, harness);
            const googleButton = findElement(mounted.tree, isGoogleButton);
            assert.ok(googleButton);

            const onSuccess = googleButton.props.onSuccess as (
                response: { credential: string }
            ) => Promise<void>;
            await onSuccess({ credential: "synthetic-google-id-token" });

            assert.equal(requests.length, 1);
            const errorTree = mounted.render();
            const alert = findElement(
                errorTree,
                (element) => element.props.role === "alert"
            );
            assert.ok(alert);
            assert.match(getText(alert), /Google account was rejected/);
        },
        async () =>
            Response.json(
                { message: "Google account was rejected" },
                { status: 401 }
            )
    );
});
