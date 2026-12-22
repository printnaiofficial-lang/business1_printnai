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
    authorization: string | null;
};

type BrowserStorage = {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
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
                                export function useCallback(callback) {
                                    return callback;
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

function mountLogin(
    Login: LoginComponent,
    harness: HookHarness,
    onAuthenticated: () => void = () => undefined
): {
    render(): unknown;
    tree: unknown;
} {
    const props = { onAuthenticated };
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
    run: (requests: FetchRecord[], storage: BrowserStorage) => Promise<void>,
    respond: () => Promise<Response>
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
        requests.push({
            url: String(input),
            method: init?.method ?? "GET",
            body: init?.body,
            authorization: new Headers(init?.headers).get("Authorization"),
        });
        return respond();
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

async function flushPendingSessionCheck(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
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

test("Google login restores the same customer session after a browser refresh", async () => {
    await withBrowserGlobals(
        async (requests, storage) => {
            let authenticationCount = 0;
            const { Login, harness } = await loadLogin("test-client-id");
            const mounted = mountLogin(Login, harness, () => {
                authenticationCount += 1;
            });
            const googleButton = findElement(mounted.tree, isGoogleButton);
            assert.ok(googleButton);

            const onSuccess = googleButton.props.onSuccess as (
                response: { credential: string }
            ) => Promise<void>;
            await onSuccess({ credential: "synthetic-google-id-token" });
            assert.equal(storage.getItem("printnai_token"), "google-customer-jwt");
            assert.equal(authenticationCount, 0);

            const continueButton = findElement(
                mounted.render(),
                (element) =>
                    element.type === "button" &&
                    getText(element).includes("Continue to PrintNAI")
            );
            assert.ok(continueButton);
            (continueButton.props.onClick as () => void)();
            assert.equal(authenticationCount, 1);

            const refreshed = await loadLogin("test-client-id");
            mountLogin(refreshed.Login, refreshed.harness, () => {
                authenticationCount += 1;
            });
            await flushPendingSessionCheck();

            assert.equal(authenticationCount, 2);
            assert.equal(requests.length, 2);
            assert.equal(requests[0].method, "POST");
            assert.match(requests[0].url, /\/auth\/google\/customer$/);
            assert.equal(requests[1].method, "GET");
            assert.match(requests[1].url, /\/api\/auth\/me$/);
            assert.equal(
                requests[1].authorization,
                "Bearer google-customer-jwt"
            );
            assert.equal(storage.getItem("printnai_token"), "google-customer-jwt");
        },
        (() => {
            const responses = [
                Response.json({
                    success: true,
                    token: "google-customer-jwt",
                    user: { role: "customer" },
                }),
                Response.json({
                    success: true,
                    user: { role: "customer" },
                }),
            ];
            let responseIndex = 0;
            return async () => {
                const response = responses[responseIndex++];
                assert.ok(response);
                return response;
            };
        })()
    );
});

test("password login restores the same customer session after a browser refresh", async () => {
    await withBrowserGlobals(
        async (requests, storage) => {
            let authenticationCount = 0;
            const { Login, harness } = await loadLogin("test-client-id");
            const mounted = mountLogin(Login, harness, () => {
                authenticationCount += 1;
            });
            const emailInput = findElement(
                mounted.render(),
                (element) =>
                    element.type === "input" && element.props.type === "email"
            );
            const passwordInput = findElement(
                mounted.render(),
                (element) =>
                    element.type === "input" && element.props.type === "password"
            );
            assert.ok(emailInput);
            assert.ok(passwordInput);
            (
                emailInput.props.onChange as (
                    event: { target: { value: string } }
                ) => void
            )({ target: { value: "customer@example.test" } });
            (
                passwordInput.props.onChange as (
                    event: { target: { value: string } }
                ) => void
            )({ target: { value: "synthetic-password" } });

            const form = findElement(
                mounted.render(),
                (element) => element.type === "form"
            );
            assert.ok(form);
            await (
                form.props.onSubmit as (
                    event: { preventDefault(): void }
                ) => Promise<void>
            )({ preventDefault: () => undefined });
            assert.equal(storage.getItem("printnai_token"), "password-customer-jwt");
            assert.equal(authenticationCount, 1);

            const refreshed = await loadLogin("test-client-id");
            mountLogin(refreshed.Login, refreshed.harness, () => {
                authenticationCount += 1;
            });
            await flushPendingSessionCheck();

            assert.equal(authenticationCount, 2);
            assert.equal(requests.length, 2);
            assert.match(requests[0].url, /\/api\/auth\/login$/);
            assert.match(requests[1].url, /\/api\/auth\/me$/);
            assert.equal(
                requests[1].authorization,
                "Bearer password-customer-jwt"
            );
        },
        (() => {
            const responses = [
                Response.json({
                    success: true,
                    token: "password-customer-jwt",
                    user: { role: "customer" },
                }),
                Response.json({
                    success: true,
                    user: { role: "customer" },
                }),
            ];
            let responseIndex = 0;
            return async () => {
                const response = responses[responseIndex++];
                assert.ok(response);
                return response;
            };
        })()
    );
});

test("a temporary session-check failure preserves the token and Retry restores the customer session", async () => {
    await withBrowserGlobals(
        async (requests, storage) => {
            storage.setItem("printnai_token", "customer-jwt");
            let authenticationCount = 0;
            const { Login, harness } = await loadLogin("test-client-id");
            const mounted = mountLogin(Login, harness, () => {
                authenticationCount += 1;
            });
            await flushPendingSessionCheck();

            const unavailableTree = mounted.render();
            assert.match(getText(unavailableTree), /couldn't verify your saved session/i);
            assert.equal(
                findElement(unavailableTree, (element) => element.type === "form"),
                undefined
            );
            assert.equal(storage.getItem("printnai_token"), "customer-jwt");
            assert.equal(authenticationCount, 0);

            const retryButton = findElement(
                unavailableTree,
                (element) =>
                    element.type === "button" && getText(element) === "Retry"
            );
            assert.ok(retryButton);
            await (retryButton.props.onClick as () => Promise<void>)();

            assert.equal(authenticationCount, 1);
            assert.equal(storage.getItem("printnai_token"), "customer-jwt");
            assert.equal(requests.length, 2);
            assert.equal(requests[0].authorization, "Bearer customer-jwt");
            assert.equal(requests[1].authorization, "Bearer customer-jwt");
            assert.equal(
                findElement(
                    mounted.render(),
                    (element) => element.type === "form"
                ),
                undefined
            );
        },
        (() => {
            const responses = [
                new Response(null, { status: 503 }),
                Response.json({
                    success: true,
                    user: { role: "customer" },
                }),
            ];
            let responseIndex = 0;
            return async () => {
                const response = responses[responseIndex++];
                assert.ok(response);
                return response;
            };
        })()
    );
});

test("network, server, and malformed session responses preserve the token without showing login", async () => {
    const temporaryFailures: Array<{
        name: string;
        respond: () => Promise<Response>;
    }> = [
        {
            name: "network failure",
            respond: async () => {
                throw new TypeError("fetch failed");
            },
        },
        {
            name: "HTTP 500",
            respond: async () => new Response(null, { status: 500 }),
        },
        {
            name: "malformed JSON",
            respond: async () => new Response("not-json", { status: 200 }),
        },
    ];

    for (const failure of temporaryFailures) {
        await withBrowserGlobals(
            async (_requests, storage) => {
                storage.setItem("printnai_token", "customer-jwt");
                const { Login, harness } = await loadLogin("test-client-id");
                const mounted = mountLogin(Login, harness);
                await flushPendingSessionCheck();

                const tree = mounted.render();
                assert.equal(
                    storage.getItem("printnai_token"),
                    "customer-jwt",
                    failure.name
                );
                assert.equal(
                    findElement(tree, (element) => element.type === "form"),
                    undefined,
                    failure.name
                );
            },
            failure.respond
        );
    }
});

test("invalid, inactive, and wrong-role sessions are rejected instead of restored", async () => {
    const invalidResponses = [
        {
            name: "invalid or expired token",
            response: new Response(null, { status: 401 }),
        },
        {
            name: "wrong Customer role",
            response: Response.json({
                success: true,
                user: { role: "shop_owner" },
            }),
        },
        {
            name: "inactive account",
            response: new Response(null, { status: 401 }),
        },
    ];

    for (const [index, invalidSession] of invalidResponses.entries()) {
        await withBrowserGlobals(
            async (_requests, storage) => {
                storage.setItem("printnai_token", `invalid-customer-jwt-${index}`);
                let authenticationCount = 0;
                const { Login, harness } = await loadLogin("test-client-id");
                const mounted = mountLogin(Login, harness, () => {
                    authenticationCount += 1;
                });
                await flushPendingSessionCheck();

                const tree = mounted.render();
                assert.equal(
                    storage.getItem("printnai_token"),
                    null,
                    invalidSession.name
                );
                assert.ok(
                    findElement(tree, (element) => element.type === "form"),
                    invalidSession.name
                );
                assert.equal(authenticationCount, 0, invalidSession.name);
            },
            async () => invalidSession.response
        );
    }
});

test("Customer can request, verify, and complete password reset without sending a stored JWT", async () => {
    await withBrowserGlobals(
        async (requests, storage) => {
            const { Login, harness } = await loadLogin("test-client-id");
            const mounted = mountLogin(Login, harness);
            const forgotButton = findElement(
                mounted.render(),
                (element) =>
                    element.type === "button" &&
                    getText(element) === "Forgot Password?"
            );
            assert.ok(forgotButton);
            (forgotButton.props.onClick as () => void)();

            const emailInput = findElement(
                mounted.render(),
                (element) => element.props["aria-label"] === "Email"
            );
            assert.ok(emailInput);
            (
                emailInput.props.onChange as (
                    event: { target: { value: string } }
                ) => void
            )({ target: { value: " Customer@example.test " } });

            const requestForm = findElement(
                mounted.render(),
                (element) => element.type === "form"
            );
            assert.ok(requestForm);
            await (
                requestForm.props.onSubmit as (
                    event: { preventDefault(): void }
                ) => Promise<void>
            )({ preventDefault: () => undefined });

            let tree = mounted.render();
            assert.match(getText(tree), /cannot confirm delivery/i);
            assert.match(getText(tree), /Resend code in 60s/);
            const codeInput = findElement(
                tree,
                (element) =>
                    element.props["aria-label"] ===
                    "Six-digit verification code"
            );
            assert.ok(codeInput);
            (
                codeInput.props.onChange as (
                    event: { target: { value: string } }
                ) => void
            )({ target: { value: "12a4567" } });

            const verifyForm = findElement(
                mounted.render(),
                (element) => element.type === "form"
            );
            assert.ok(verifyForm);
            await (
                verifyForm.props.onSubmit as (
                    event: { preventDefault(): void }
                ) => Promise<void>
            )({ preventDefault: () => undefined });

            tree = mounted.render();
            const newPassword = findElement(
                tree,
                (element) => element.props["aria-label"] === "New password"
            );
            const confirmPassword = findElement(
                tree,
                (element) =>
                    element.props["aria-label"] === "Confirm new password"
            );
            assert.ok(newPassword);
            assert.ok(confirmPassword);
            assert.equal(newPassword.props.type, "password");
            const showPassword = findElement(
                tree,
                (element) => element.props["aria-label"] === "Show new password"
            );
            assert.ok(showPassword);
            (showPassword.props.onClick as () => void)();
            tree = mounted.render();
            assert.equal(
                findElement(
                    tree,
                    (element) => element.props["aria-label"] === "New password"
                )?.props.type,
                "text"
            );

            const updatedPassword = findElement(
                tree,
                (element) => element.props["aria-label"] === "New password"
            );
            const updatedConfirmation = findElement(
                tree,
                (element) =>
                    element.props["aria-label"] === "Confirm new password"
            );
            assert.ok(updatedPassword);
            assert.ok(updatedConfirmation);
            (
                updatedPassword.props.onChange as (
                    event: { target: { value: string } }
                ) => void
            )({ target: { value: "new-customer-password" } });
            (
                updatedConfirmation.props.onChange as (
                    event: { target: { value: string } }
                ) => void
            )({ target: { value: "new-customer-password" } });

            const resetForm = findElement(
                mounted.render(),
                (element) => element.type === "form"
            );
            assert.ok(resetForm);
            await (
                resetForm.props.onSubmit as (
                    event: { preventDefault(): void }
                ) => Promise<void>
            )({ preventDefault: () => undefined });

            tree = mounted.render();
            assert.match(getText(tree), /Your password has been updated/);
            assert.equal(requests.length, 3);
            assert.deepEqual(
                requests.map((request) => new URL(request.url).pathname),
                [
                    "/api/auth/forgot-password",
                    "/api/auth/verify-reset-code",
                    "/api/auth/reset-password",
                ]
            );
            assert.ok(requests.every((request) => request.authorization === null));
            assert.deepEqual(JSON.parse(String(requests[0].body)), {
                email: "customer@example.test",
            });
            assert.deepEqual(JSON.parse(String(requests[1].body)), {
                email: "customer@example.test",
                code: "124567",
            });
            assert.deepEqual(JSON.parse(String(requests[2].body)), {
                resetToken: "R".repeat(43),
                password: "new-customer-password",
            });
            assert.equal(storage.getItem("printnai_token"), null);

            const backButton = findElement(
                tree,
                (element) =>
                    element.type === "button" &&
                    getText(element) === "Back to login"
            );
            assert.ok(backButton);
            (backButton.props.onClick as () => void)();
            assert.match(getText(mounted.render()), /Welcome to PrintNAI/);
        },
        (() => {
            const responses = [
                Response.json(
                    { success: true, message: "If eligible, a code may be delivered." },
                    { status: 202 }
                ),
                Response.json({
                    success: true,
                    resetToken: "R".repeat(43),
                }),
                Response.json({
                    success: true,
                    message: "Your password has been reset.",
                }),
            ];
            let responseIndex = 0;
            return async () => {
                const response = responses[responseIndex++];
                assert.ok(response);
                return response;
            };
        })()
    );
});

test("incorrect or expired reset codes display a safe retry message", async () => {
    await withBrowserGlobals(
        async (requests) => {
            const { Login, harness } = await loadLogin("test-client-id");
            const mounted = mountLogin(Login, harness);
            const forgot = findElement(
                mounted.render(),
                (element) =>
                    element.type === "button" &&
                    getText(element) === "Forgot Password?"
            );
            assert.ok(forgot);
            (forgot.props.onClick as () => void)();

            const email = findElement(
                mounted.render(),
                (element) => element.props["aria-label"] === "Email"
            );
            assert.ok(email);
            (
                email.props.onChange as (
                    event: { target: { value: string } }
                ) => void
            )({ target: { value: "customer@example.test" } });
            const emailForm = findElement(
                mounted.render(),
                (element) => element.type === "form"
            );
            assert.ok(emailForm);
            await (
                emailForm.props.onSubmit as (
                    event: { preventDefault(): void }
                ) => Promise<void>
            )({ preventDefault: () => undefined });

            const code = findElement(
                mounted.render(),
                (element) =>
                    element.props["aria-label"] ===
                    "Six-digit verification code"
            );
            assert.ok(code);
            (
                code.props.onChange as (
                    event: { target: { value: string } }
                ) => void
            )({ target: { value: "123456" } });
            const codeForm = findElement(
                mounted.render(),
                (element) => element.type === "form"
            );
            assert.ok(codeForm);
            await (
                codeForm.props.onSubmit as (
                    event: { preventDefault(): void }
                ) => Promise<void>
            )({ preventDefault: () => undefined });

            const alert = findElement(
                mounted.render(),
                (element) => element.props.role === "alert"
            );
            assert.ok(alert);
            assert.match(getText(alert), /invalid or expired/i);
            assert.equal(requests.length, 2);
            assert.ok(requests.every((request) => request.authorization === null));
        },
        (() => {
            let responseIndex = 0;
            return async () => {
                responseIndex += 1;
                if (responseIndex === 1) {
                    return Response.json(
                        { success: true, message: "If eligible, a code may be delivered." },
                        { status: 202 }
                    );
                }
                return Response.json(
                    {
                        success: false,
                        message: "The reset code is invalid or expired.",
                    },
                    { status: 400 }
                );
            };
        })()
    );
});
