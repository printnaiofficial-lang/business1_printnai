import { useCallback, useEffect, useState } from "react";
import { GoogleLogin, type CredentialResponse } from "@react-oauth/google";
import {
    checkSavedSession,
    login,
    loginWithGoogle,
    registerCustomer,
    requireCustomerToken,
    type SavedSessionStatus,
} from "./api";
import { GOOGLE_CLIENT_ID } from "./googleIdentity";
import PasswordEye from "./components/PasswordEye";
import PasswordReset from "./components/PasswordReset";

type LoginProps = {
    onAuthenticated?: () => void;
};

function Login({ onAuthenticated }: LoginProps) {
    const [isRegistering, setIsRegistering] = useState(false);
    const [name, setName] = useState("");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");

    const [message, setMessage] = useState("");
    const [successMessage, setSuccessMessage] = useState("");
    const [sessionMessage, setSessionMessage] = useState("");
    const [sessionUnavailable, setSessionUnavailable] = useState(false);
    const [retryingSession, setRetryingSession] = useState(false);
    const [loading, setLoading] = useState(false);
    const [googleLoading, setGoogleLoading] = useState(false);
    const [googleSuccessPending, setGoogleSuccessPending] = useState(false);
    const [showPasswordReset, setShowPasswordReset] = useState(false);
    const [passwordVisible, setPasswordVisible] = useState(false);
    const isBusy = loading || googleLoading;

    // Important:
    // Start with false. We first check whether the saved token is valid.
    const [loggedIn, setLoggedIn] = useState(false);

    const [checkingSession, setCheckingSession] = useState(true);

    const applySessionStatus = useCallback((
        sessionStatus: SavedSessionStatus,
        checkedToken: string
    ) => {
        const currentToken = localStorage.getItem("printnai_token");
        if (currentToken !== checkedToken) {
            setLoggedIn(false);
            setSessionMessage(
                currentToken
                    ? "Your saved session changed while it was being checked. Retry to verify it."
                    : ""
            );
            setSessionUnavailable(Boolean(currentToken));
            return;
        }

        if (sessionStatus === "valid") {
            setSessionUnavailable(false);
            setSessionMessage("");
            setLoggedIn(true);
            onAuthenticated?.();
        } else if (sessionStatus === "invalid") {
            localStorage.removeItem("printnai_token");
            setSessionUnavailable(false);
            setSessionMessage("");
            setLoggedIn(false);
        } else {
            setSessionUnavailable(true);
            setSessionMessage(
                "We couldn't verify your saved session. It has been preserved in this browser; retry when the service is available."
            );
        }
    }, [onAuthenticated]);

    // ============================================================
    // CHECK EXISTING LOGIN SESSION
    // ============================================================

    useEffect(() => {
        let isCurrent = true;

        async function checkSession() {
            const token =
                localStorage.getItem("printnai_token");

            // No saved token = show login
            if (!token) {
                setLoggedIn(false);
                setCheckingSession(false);
                return;
            }

            const sessionStatus = await checkSavedSession(token);
            if (!isCurrent) return;

            applySessionStatus(sessionStatus, token);
            setCheckingSession(false);
        }

        void checkSession();

        return () => {
            isCurrent = false;
        };
    }, [applySessionStatus]);

    async function handleRetrySession() {
        const token = localStorage.getItem("printnai_token");
        if (!token) {
            setLoggedIn(false);
            setSessionUnavailable(false);
            setSessionMessage("");
            return;
        }

        setRetryingSession(true);
        try {
            const sessionStatus = await checkSavedSession(token);
            applySessionStatus(sessionStatus, token);
        } finally {
            setRetryingSession(false);
        }
    }

    // ============================================================
    // LOGIN
    // ============================================================

    async function handleLogin(
        e: React.FormEvent
    ) {
        e.preventDefault();

        try {
            setLoading(true);
            setMessage("");
            setSuccessMessage("");

            const token = requireCustomerToken(await login(email, password));

            // Save JWT
            localStorage.setItem(
                "printnai_token",
                token
            );

            setLoggedIn(true);
            onAuthenticated?.();
        } catch (error) {
            setMessage(
                error instanceof Error
                    ? error.message
                    : "Login failed"
            );
        } finally {
            setLoading(false);
        }
    }

    async function handleRegister(e: React.FormEvent) {
        e.preventDefault();
        setMessage("");
        setSuccessMessage("");

        const normalizedName = name.trim();
        const normalizedEmail = email.trim().toLowerCase();

        if (!normalizedName) {
            setMessage("Enter your name to create an account.");
            return;
        }
        if (password.length < 8) {
            setMessage("Your password must be at least 8 characters.");
            return;
        }
        if (password !== confirmPassword) {
            setMessage("The passwords do not match.");
            return;
        }

        try {
            setLoading(true);
            await registerCustomer(normalizedName, normalizedEmail, password);
            setIsRegistering(false);
            setName("");
            setPassword("");
            setConfirmPassword("");
            setSuccessMessage(
                "Account created. Your email has not been verified. Sign in to continue."
            );
        } catch (error) {
            setMessage(
                error instanceof Error
                    ? error.message
                    : "Account creation failed. Please try again."
            );
        } finally {
            setLoading(false);
        }
    }

    async function handleGoogleSuccess(
        credentialResponse: CredentialResponse
    ) {
        if (!credentialResponse.credential) {
            setMessage("Google did not return a sign-in credential. Please try again.");
            return;
        }

        try {
            setGoogleLoading(true);
            setMessage("");
            setSuccessMessage("");

            const token = requireCustomerToken(
                await loginWithGoogle(credentialResponse.credential)
            );

            localStorage.setItem("printnai_token", token);
            setSuccessMessage("Google sign-in successful. Opening your account...");
            setGoogleSuccessPending(true);
        } catch (error) {
            setMessage(
                error instanceof Error
                    ? error.message
                    : "Google sign-in failed. Please try again."
            );
        } finally {
            setGoogleLoading(false);
        }
    }

    function handleGoogleError() {
        setGoogleLoading(false);
        setMessage(
            "Google sign-in was cancelled or could not be completed. Try again or use email and password."
        );
    }

    function switchForm() {
        if (isBusy) return;
        setIsRegistering((current) => !current);
        setMessage("");
        setSuccessMessage("");
        setPassword("");
        setConfirmPassword("");
    }

    // ============================================================
    // LOGGED IN
    // ============================================================

    if (checkingSession || loggedIn) {
        return null;
    }

    if (sessionUnavailable) {
        return (
            <div
                style={{
                    maxWidth: 420,
                    margin: "80px auto",
                    padding: 24,
                    textAlign: "center",
                    fontFamily: "Arial, sans-serif",
                }}
            >
                <p role="status">
                    {retryingSession
                        ? "Checking your saved session..."
                        : sessionMessage}
                </p>
                <button
                    type="button"
                    onClick={handleRetrySession}
                    disabled={retryingSession}
                >
                    {retryingSession ? "Retrying..." : "Retry"}
                </button>
            </div>
        );
    }

    if (showPasswordReset) {
        return (
            <PasswordReset
                onBackToLogin={() => setShowPasswordReset(false)}
            />
        );
    }

    if (googleSuccessPending) {
        return (
            <div
                style={{
                    maxWidth: 420,
                    margin: "80px auto",
                    padding: 24,
                    textAlign: "center",
                    fontFamily: "Arial, sans-serif",
                }}
            >
                <p role="status">{successMessage}</p>
                <button
                    type="button"
                    onClick={() => {
                        setLoggedIn(true);
                        onAuthenticated?.();
                    }}
                    style={{
                        width: "100%",
                        padding: 12,
                        background: "#02C39A",
                        color: "white",
                        border: "none",
                        borderRadius: 8,
                        cursor: "pointer",
                        fontSize: 16,
                        fontWeight: "bold",
                    }}
                >
                    Continue to PrintNAI
                </button>
            </div>
        );
    }

    // ============================================================
    // LOGIN SCREEN
    // ============================================================

    return (
        <div
            style={{
                maxWidth: 420,
                margin: "80px auto",
                padding: 24,
                fontFamily:
                    "Arial, sans-serif",
            }}
        >
            <h1>{isRegistering ? "Create your account" : "Welcome to PrintNAI"}</h1>

            <p>{isRegistering ? "Sign up to start printing." : "Login to start printing."}</p>

            <form
                onSubmit={isRegistering ? handleRegister : handleLogin}
            >
                {isRegistering && (
                    <input
                        type="text"
                        placeholder="Full name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        autoComplete="name"
                        maxLength={100}
                        required
                        disabled={isBusy}
                        style={{
                            width: "100%",
                            padding: 12,
                            marginBottom: 12,
                            boxSizing: "border-box",
                            border: "1px solid #CBD5E1",
                            borderRadius: 8,
                        }}
                    />
                )}
                <input
                    type="email"
                    placeholder="Email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                    required
                    disabled={isBusy}
                    style={{
                        width: "100%",
                        padding: 12,
                        marginBottom: 12,
                        boxSizing:
                            "border-box",
                        border:
                            "1px solid #CBD5E1",
                        borderRadius: 8,
                    }}
                />

                <div style={{ position: "relative", marginBottom: 16 }}>
                <input
                    type={passwordVisible ? "text" : "password"}
                    placeholder="Password"
                    value={password}
                    onChange={(e) =>
                        setPassword(
                            e.target.value
                        )
                    }
                    autoComplete={isRegistering ? "new-password" : "current-password"}
                    minLength={isRegistering ? 8 : undefined}
                    required
                    disabled={isBusy}
                    style={{
                        width: "100%",
                        padding: 12,
                        paddingRight: 44,
                        boxSizing:
                            "border-box",
                        border:
                            "1px solid #CBD5E1",
                        borderRadius: 8,
                    }}
                />
                    <PasswordEye
                        visible={passwordVisible}
                        onToggle={() => setPasswordVisible((current) => !current)}
                        disabled={isBusy}
                    />
                </div>

                {isRegistering && (
                    <input
                        type={passwordVisible ? "text" : "password"}
                        placeholder="Confirm password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        autoComplete="new-password"
                        minLength={8}
                        required
                        disabled={isBusy}
                        style={{
                            width: "100%",
                            padding: 12,
                            marginBottom: 16,
                            boxSizing: "border-box",
                            border: "1px solid #CBD5E1",
                            borderRadius: 8,
                        }}
                    />
                )}

                <button
                    type="submit"
                    disabled={isBusy}
                    style={{
                        width: "100%",
                        padding: 12,
                        background:
                            "#02C39A",
                        color: "white",
                        border: "none",
                        borderRadius: 8,
                        cursor: isBusy
                            ? "not-allowed"
                            : "pointer",
                        fontSize: 16,
                        fontWeight:
                            "bold",
                    }}
                >
                    {loading
                        ? (isRegistering ? "Creating account..." : "Logging in...")
                        : googleLoading
                            ? "Signing in..."
                            : (isRegistering ? "Create account" : "Login")}
                </button>
            </form>

            {!isRegistering && (
                <p style={{ marginTop: 12, textAlign: "right" }}>
                    <button
                        type="button"
                        onClick={() => {
                            setMessage("");
                            setSuccessMessage("");
                            setShowPasswordReset(true);
                        }}
                        disabled={isBusy}
                        style={{
                            border: 0,
                            padding: 0,
                            background: "transparent",
                            color: "#0F766E",
                            cursor: isBusy ? "not-allowed" : "pointer",
                        }}
                    >
                        Forgot Password?
                    </button>
                </p>
            )}

            <div
                aria-hidden="true"
                style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    margin: "20px 0",
                    color: "#64748B",
                    fontSize: 14,
                }}
            >
                <span style={{ height: 1, flex: 1, background: "#CBD5E1" }} />
                or continue with
                <span style={{ height: 1, flex: 1, background: "#CBD5E1" }} />
            </div>

            <div
                aria-busy={googleLoading}
                style={{ display: "flex", justifyContent: "center", minHeight: 40 }}
            >
                {isBusy ? (
                    <p role="status" style={{ margin: 0 }}>
                        {googleLoading
                            ? "Signing in with Google..."
                            : (isRegistering
                                ? "Creating account..."
                                : "Logging in...")}
                    </p>
                ) : GOOGLE_CLIENT_ID ? (
                    <GoogleLogin
                        onSuccess={handleGoogleSuccess}
                        onError={handleGoogleError}
                        useOneTap
                        context={isRegistering ? "signup" : "signin"}
                        promptMomentNotification={(notification) => {
                            if (
                                notification.isSkippedMoment() &&
                                ["user_cancel", "tap_outside"].includes(
                                    notification.getSkippedReason()
                                )
                            ) {
                                setMessage(
                                    "Google sign-in was cancelled. You can try again or use email and password."
                                );
                            }
                        }}
                        click_listener={() => {
                            setMessage("");
                            setSuccessMessage("");
                        }}
                        theme="outline"
                        size="large"
                        text="continue_with"
                        shape="rectangular"
                        width="372"
                    />
                ) : (
                    <p role="status" style={{ margin: 0 }}>
                        Google sign-in is unavailable. Use email and password instead.
                    </p>
                )}
            </div>

            <p style={{ marginTop: 16, textAlign: "center" }}>
                {isRegistering ? "Already have an account? " : "New to PrintNAI? "}
                <button
                    type="button"
                    onClick={switchForm}
                    disabled={isBusy}
                    style={{
                        border: 0,
                        padding: 0,
                        background: "transparent",
                        color: "#0F766E",
                        cursor: isBusy ? "not-allowed" : "pointer",
                        fontWeight: "bold",
                    }}
                >
                    {isRegistering ? "Sign in" : "Create an account"}
                </button>
            </p>

            {message && (
                <p
                    role="alert"
                    style={{
                        marginTop: 16,
                        color: "#DC2626",
                    }}
                >
                    {message}
                </p>
            )}
            {successMessage && (
                <p role="status" style={{ marginTop: 16, color: "#047857" }}>
                    {successMessage}
                </p>
            )}
        </div>
    );
}

export default Login;
