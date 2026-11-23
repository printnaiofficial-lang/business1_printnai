import { useEffect, useState } from "react";
import { login } from "./api";

type LoginProps = {
    onAuthenticated?: () => void;
};

function Login({ onAuthenticated }: LoginProps) {
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");

    const [message, setMessage] = useState("");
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
                    "http://localhost:5000/api/auth/me",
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

                const data = await response.json();

                console.log(
                    "Existing session:",
                    data
                );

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

    // ============================================================
    // LOGOUT
    // ============================================================

    function handleLogout() {
        console.log("Logging out...");

        // Delete saved authentication token
        localStorage.removeItem(
            "printnai_token"
        );

        // Clear login state
        setLoggedIn(false);

        // Clear login form
        setEmail("");
        setPassword("");

        // Clear message
        setMessage("");

        // Force browser back to login state
        window.location.href = "/";
    }

    // ============================================================
    // CHECKING SESSION
    // ============================================================

    if (checkingSession) {
        return (
            <div
                style={{
                    maxWidth: 420,
                    margin: "100px auto",
                    padding: 24,
                    textAlign: "center",
                    fontFamily:
                        "Arial, sans-serif",
                }}
            >
                <h2>
                    Checking session...
                </h2>

                <p>
                    Please wait.
                </p>
            </div>
        );
    }

    // ============================================================
    // LOGGED IN
    // ============================================================

    if (loggedIn) {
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
            <h1>
                Welcome to PrintNAI
            </h1>

            <p>
                Login to start printing.
            </p>

            <form
                onSubmit={handleLogin}
            >
                <input
                    type="email"
                    placeholder="Email"
                    value={email}
                    onChange={(e) =>
                        setEmail(
                            e.target.value
                        )
                    }
                    required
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
                    required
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
                        ? "Logging in..."
                        : "Login"}
                </button>
            </form>

            {message && (
                <p
                    style={{
                        marginTop: 16,
                        color: "#DC2626",
                    }}
                >
                    {message}
                </p>
            )}
        </div>
    );
}

export default Login;