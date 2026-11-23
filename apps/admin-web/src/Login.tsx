
import "./Login.css";

function Login() {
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

                <button className="google-login-button" disabled>
                    <span className="google-icon">G</span>
                    Continue with Google
                </button>

                <p className="login-note">
                    Google Sign-In will be enabled after OAuth configuration.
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
