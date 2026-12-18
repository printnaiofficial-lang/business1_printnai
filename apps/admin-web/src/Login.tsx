
import { GoogleLogin } from "@react-oauth/google";
import type { CredentialResponse } from "@react-oauth/google";
import { API_BASE_URL } from "./api";
import "./Login.css";

function Login() {
    const handleGoogleSuccess = async (
        credentialResponse: CredentialResponse
    ) => {
        try {
            if (!credentialResponse.credential) {
                alert("Google login failed. No credential received.");
                return;
            }

            const response = await fetch(
                `${API_BASE_URL}/api/auth/google`,
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({
                        credential: credentialResponse.credential,
                    }),
                }
            );

            const data = await response.json();

            if (!response.ok) {
                alert(data.message || "Admin login failed");
                return;
            }

            localStorage.setItem("adminToken", data.token);
            localStorage.setItem(
                "adminUser",
                JSON.stringify(data.user)
            );

            window.dispatchEvent(new Event("admin-login-success"));

            // Dashboard integration will be added in the next step.
        } catch (error) {
            console.error("Google login error:", error);
            alert("Unable to connect to PrintNAI server.");
        }
    };

    const handleGoogleFailure = () => {
        alert("Google Sign-In failed. Please try again.");
    };

    return (
        <div className="login-container">
            <div className="login-card">

                <div className="login-brand">
                    <h1>PrintNAI</h1>
                    <p>ADMINISTRATION PORTAL</p>
                </div>

                <div className="login-heading">
                    <h2>Welcome Back</h2>
                    <p>Sign in to manage your PrintNAI platform.</p>
                </div>

                <div className="google-login-button">
                    <GoogleLogin
                        onSuccess={handleGoogleSuccess}
                        onError={handleGoogleFailure}
                        theme="outline"
                        size="large"
                        text="continue_with"
                        shape="rectangular"
                        width="280"
                    />
                </div>

                <p className="login-note">
                    Sign in using your authorized administrator Google account.
                </p>

                <div className="login-footer">
                    <p>Authorized administrators only.</p>
                    <p>© 2026 PrintNAI</p>
                </div>

            </div>
        </div>
    );
}

export default Login;
