import { useEffect, useState } from "react";
import {
    requestPasswordReset,
    resetCustomerPassword,
    verifyPasswordResetCode,
} from "../api";

type PasswordResetProps = {
    onBackToLogin: () => void;
};

type ResetStep = "email" | "code" | "password" | "success";

const REQUEST_INFO =
    "If this address matches an eligible account, a code may be delivered. We cannot confirm delivery; if you do not receive one, try again later.";

function PasswordReset({ onBackToLogin }: PasswordResetProps) {
    const [step, setStep] = useState<ResetStep>("email");
    const [email, setEmail] = useState("");
    const [code, setCode] = useState("");
    const [resetToken, setResetToken] = useState("");
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);
    const [loading, setLoading] = useState(false);
    const [resendCooldown, setResendCooldown] = useState(0);
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");

    useEffect(() => {
        if (resendCooldown <= 0) return;

        const timer = window.setTimeout(() => {
            setResendCooldown((remaining) => Math.max(remaining - 1, 0));
        }, 1000);

        return () => window.clearTimeout(timer);
    }, [resendCooldown]);

    async function sendCode(nextEmail: string) {
        setLoading(true);
        setError("");
        setMessage("");
        try {
            await requestPasswordReset(nextEmail);
            setEmail(nextEmail);
            setStep("code");
            setResendCooldown(60);
            setMessage(REQUEST_INFO);
        } catch (requestError) {
            setError(
                requestError instanceof Error
                    ? requestError.message
                    : "Unable to request a reset code. Please try again."
            );
        } finally {
            setLoading(false);
        }
    }

    async function handleRequestCode(event: React.FormEvent) {
        event.preventDefault();
        await sendCode(email.trim().toLowerCase());
    }

    async function handleVerifyCode(event: React.FormEvent) {
        event.preventDefault();
        setLoading(true);
        setError("");
        setMessage("");
        try {
            const verifiedToken = await verifyPasswordResetCode(email, code);
            setResetToken(verifiedToken);
            setCode("");
            setStep("password");
        } catch (verifyError) {
            setError(
                verifyError instanceof Error
                    ? verifyError.message
                    : "The code is invalid or expired. Request a new code and try again."
            );
        } finally {
            setLoading(false);
        }
    }

    async function handleResetPassword(event: React.FormEvent) {
        event.preventDefault();
        setError("");
        setMessage("");

        if (password.length < 8) {
            setError("Your password must be at least 8 characters.");
            return;
        }
        if (new TextEncoder().encode(password).byteLength > 72) {
            setError("Your password must be no more than 72 UTF-8 bytes.");
            return;
        }
        if (password !== confirmPassword) {
            setError("The passwords do not match.");
            return;
        }

        setLoading(true);
        try {
            await resetCustomerPassword(resetToken, password);
            setResetToken("");
            setPassword("");
            setConfirmPassword("");
            setStep("success");
        } catch (resetError) {
            setError(
                resetError instanceof Error
                    ? resetError.message
                    : "Unable to reset your password. Request a new code and try again."
            );
        } finally {
            setLoading(false);
        }
    }

    const inputStyle: React.CSSProperties = {
        width: "100%",
        padding: 12,
        marginBottom: 14,
        boxSizing: "border-box",
        border: "1px solid #CBD5E1",
        borderRadius: 8,
    };
    const buttonStyle: React.CSSProperties = {
        width: "100%",
        padding: 12,
        background: "#02C39A",
        color: "white",
        border: "none",
        borderRadius: 8,
        cursor: loading ? "not-allowed" : "pointer",
        fontSize: 16,
        fontWeight: "bold",
    };
    const secondaryButtonStyle: React.CSSProperties = {
        border: 0,
        padding: 0,
        background: "transparent",
        color: "#0F766E",
        cursor: loading ? "not-allowed" : "pointer",
        fontWeight: "bold",
    };

    return (
        <main
            style={{
                maxWidth: 420,
                margin: "80px auto",
                padding: 24,
                boxSizing: "border-box",
                fontFamily: "Arial, sans-serif",
            }}
        >
            <h1>
                {step === "success"
                    ? "Password updated"
                    : step === "password"
                        ? "Set a new password"
                        : step === "code"
                            ? "Verify your code"
                            : "Reset your password"}
            </h1>

            {step === "email" && (
                <form onSubmit={handleRequestCode}>
                    <p>Enter the email address registered to your Customer account.</p>
                    <input
                        type="email"
                        aria-label="Email"
                        placeholder="Email"
                        autoComplete="email"
                        maxLength={254}
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        required
                        disabled={loading}
                        style={inputStyle}
                    />
                    <button type="submit" disabled={loading} style={buttonStyle}>
                        {loading ? "Requesting code..." : "Send verification code"}
                    </button>
                </form>
            )}

            {step === "code" && (
                <form onSubmit={handleVerifyCode}>
                    <p>{message || REQUEST_INFO}</p>
                    <label htmlFor="password-reset-code">
                        Six-digit verification code
                    </label>
                    <input
                        id="password-reset-code"
                        aria-label="Six-digit verification code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{6}"
                        maxLength={6}
                        value={code}
                        onChange={(event) =>
                            setCode(event.target.value.replace(/\D/g, "").slice(0, 6))
                        }
                        required
                        disabled={loading}
                        style={inputStyle}
                    />
                    <button type="submit" disabled={loading} style={buttonStyle}>
                        {loading ? "Verifying..." : "Verify code"}
                    </button>
                    <p>
                        <button
                            type="button"
                            onClick={() => void sendCode(email)}
                            disabled={loading || resendCooldown > 0}
                            style={secondaryButtonStyle}
                        >
                            {resendCooldown > 0
                                ? `Resend code in ${resendCooldown}s`
                                : "Resend code"}
                        </button>
                        {" · "}
                        <button
                            type="button"
                            onClick={() => {
                                setStep("email");
                                setCode("");
                                setError("");
                                setMessage("");
                            }}
                            disabled={loading}
                            style={secondaryButtonStyle}
                        >
                            Change email
                        </button>
                    </p>
                </form>
            )}

            {step === "password" && (
                <form onSubmit={handleResetPassword}>
                    <p>Choose a password with at least 8 characters.</p>
                    <div style={{ display: "flex", gap: 8 }}>
                        <input
                            type={showPassword ? "text" : "password"}
                            aria-label="New password"
                            placeholder="New password"
                            autoComplete="new-password"
                            minLength={8}
                            maxLength={72}
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            required
                            disabled={loading}
                            style={inputStyle}
                        />
                        <button
                            type="button"
                            aria-label={showPassword ? "Hide new password" : "Show new password"}
                            onClick={() => setShowPassword((visible) => !visible)}
                            disabled={loading}
                        >
                            {showPassword ? "Hide" : "Show"}
                        </button>
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                        <input
                            type={showConfirmPassword ? "text" : "password"}
                            aria-label="Confirm new password"
                            placeholder="Confirm new password"
                            autoComplete="new-password"
                            minLength={8}
                            maxLength={72}
                            value={confirmPassword}
                            onChange={(event) =>
                                setConfirmPassword(event.target.value)
                            }
                            required
                            disabled={loading}
                            style={inputStyle}
                        />
                        <button
                            type="button"
                            aria-label={
                                showConfirmPassword
                                    ? "Hide confirmation password"
                                    : "Show confirmation password"
                            }
                            onClick={() =>
                                setShowConfirmPassword((visible) => !visible)
                            }
                            disabled={loading}
                        >
                            {showConfirmPassword ? "Hide" : "Show"}
                        </button>
                    </div>
                    <button type="submit" disabled={loading} style={buttonStyle}>
                        {loading ? "Updating password..." : "Set new password"}
                    </button>
                </form>
            )}

            {step === "success" && (
                <section>
                    <p role="status">
                        Your password has been updated. Sign in with your new password.
                    </p>
                    <button
                        type="button"
                        onClick={onBackToLogin}
                        style={buttonStyle}
                    >
                        Back to login
                    </button>
                </section>
            )}

            {step === "password" && (
                <p>
                    <button
                        type="button"
                        onClick={() => {
                            setResetToken("");
                            setCode("");
                            setPassword("");
                            setConfirmPassword("");
                            setStep("email");
                            setError("");
                        }}
                        disabled={loading}
                        style={secondaryButtonStyle}
                    >
                        Start over
                    </button>
                </p>
            )}

            {error && (
                <p role="alert" style={{ color: "#DC2626" }}>
                    {error}
                </p>
            )}

            {step !== "success" && (
                <p style={{ marginTop: 20 }}>
                    <button
                        type="button"
                        onClick={onBackToLogin}
                        disabled={loading}
                        style={secondaryButtonStyle}
                    >
                        Back to login
                    </button>
                </p>
            )}
        </main>
    );
}

export default PasswordReset;
