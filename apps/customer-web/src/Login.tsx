import { useEffect, useState } from "react";
import { API_BASE_URL, login, registerCustomer } from "./api";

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
    const [loading, setLoading] = useState(false);

    // Important:
    // Start with false. We first check whether the saved token is valid.
    const [loggedIn, setLoggedIn] = useState(false);

    const [checkingSession, setCheckingSession] = useState(true);

    // ============================================================
    // CHECK EXISTING LOGIN SESSION
    // ============================================================

    useEffect(() => {
        async function checkSession() {
            const token =
                localStorage.getItem("printnai_token");

            // No saved token = show login
            if (!token) {
                setLoggedIn(false);
                setCheckingSession(false);
                return;
            }

            try {
                const response = await fetch(
                    `${API_BASE_URL}/api/auth/me`,
                    {
                        method: "GET",
                        headers: {
                            Authorization: `Bearer ${token}`,
                        },
                    }
                );

                if (!response.ok) {
                    throw new Error("Session expired");
                }

                await response.json();

                setLoggedIn(true);
                onAuthenticated?.();
            } catch (error) {
                console.log(
                    "No valid session:",
                    error
                );

                // Remove invalid token
                localStorage.removeItem(
                    "printnai_token"
                );

                setLoggedIn(false);
            } finally {
                setCheckingSession(false);
            }
        }

        checkSession();
    }, []);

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

            const data = await login(
                email,
                password
            );

            // Save JWT
            localStorage.setItem(
                "printnai_token",
                data.token
            );

            console.log(
                "Logged in user:",
                data.user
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

    function switchForm() {
        if (loading) return;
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
                        disabled={loading}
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
                    disabled={loading}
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

                <input
                    type="password"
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
                    disabled={loading}
                    style={{
                        width: "100%",
                        padding: 12,
                        marginBottom: 16,
                        boxSizing:
                            "border-box",
                        border:
                            "1px solid #CBD5E1",
                        borderRadius: 8,
                    }}
                />

                {isRegistering && (
                    <input
                        type="password"
                        placeholder="Confirm password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        autoComplete="new-password"
                        minLength={8}
                        required
                        disabled={loading}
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
                    disabled={loading}
                    style={{
                        width: "100%",
                        padding: 12,
                        background:
                            "#02C39A",
                        color: "white",
                        border: "none",
                        borderRadius: 8,
                        cursor: loading
                            ? "not-allowed"
                            : "pointer",
                        fontSize: 16,
                        fontWeight:
                            "bold",
                    }}
                >
                    {loading
                        ? (isRegistering ? "Creating account..." : "Logging in...")
                        : (isRegistering ? "Create account" : "Login")}
                </button>
            </form>

            <p style={{ marginTop: 16, textAlign: "center" }}>
                {isRegistering ? "Already have an account? " : "New to PrintNAI? "}
                <button
                    type="button"
                    onClick={switchForm}
                    disabled={loading}
                    style={{
                        border: 0,
                        padding: 0,
                        background: "transparent",
                        color: "#0F766E",
                        cursor: loading ? "not-allowed" : "pointer",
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
