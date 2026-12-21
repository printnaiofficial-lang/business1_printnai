import { useEffect, useRef, useState } from "react";
import { GoogleLogin, type CredentialResponse } from "@react-oauth/google";
import {
    getCustomerGoogleLinkStatus,
    linkGoogleCustomer,
} from "../api";
import { GOOGLE_CLIENT_ID } from "../googleIdentity";

export default function AccountSettings() {
    const [googleLinked, setGoogleLinked] = useState<boolean | null>(null);
    const [loadingStatus, setLoadingStatus] = useState(true);
    const [selectingGoogleAccount, setSelectingGoogleAccount] = useState(false);
    const [linking, setLinking] = useState(false);
    const [error, setError] = useState("");
    const [success, setSuccess] = useState("");
    const linkInFlight = useRef(false);

    useEffect(() => {
        let isCurrent = true;

        async function loadStatus() {
            setLoadingStatus(true);
            setError("");
            try {
                const linked = await getCustomerGoogleLinkStatus();
                if (isCurrent) setGoogleLinked(linked);
            } catch {
                if (isCurrent) {
                    setError("Unable to load Google account status. Please retry.");
                }
            } finally {
                if (isCurrent) setLoadingStatus(false);
            }
        }

        void loadStatus();
        return () => {
            isCurrent = false;
        };
    }, []);

    async function handleGoogleSuccess(
        credentialResponse: CredentialResponse
    ) {
        const credential = credentialResponse.credential;
        if (!credential || linkInFlight.current) {
            if (!credential) {
                setError("Google did not return a credential. Please try again.");
            }
            return;
        }

        linkInFlight.current = true;
        setLinking(true);
        setError("");
        setSuccess("");

        try {
            await linkGoogleCustomer(credential);
            setGoogleLinked(true);
            setSelectingGoogleAccount(false);
            setSuccess("Google account successfully linked.");
        } catch {
            setError(
                "Google account could not be linked. Use the verified Google email on your PrintNAI account and try again."
            );
        } finally {
            linkInFlight.current = false;
            setLinking(false);
        }
    }

    function handleGoogleError() {
        setError("Google account selection was cancelled or could not be completed.");
    }

    async function retryStatus() {
        setLoadingStatus(true);
        setError("");
        try {
            setGoogleLinked(await getCustomerGoogleLinkStatus());
        } catch {
            setError("Unable to load Google account status. Please retry.");
        } finally {
            setLoadingStatus(false);
        }
    }

    return (
        <section aria-labelledby="account-security-title">
            <h2 id="account-security-title">Account &amp; Security</h2>
            <p>
                Link the verified Google account that uses your PrintNAI email.
                Your password login will continue to work.
            </p>

            {loadingStatus ? (
                <p role="status">Loading Google account status...</p>
            ) : error && googleLinked === null ? (
                <div>
                    <p role="alert">{error}</p>
                    <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => void retryStatus()}
                    >
                        Retry
                    </button>
                </div>
            ) : googleLinked ? (
                <p role="status">Google account linked.</p>
            ) : (
                <div>
                    <p role="status">Google account is not linked.</p>
                    {GOOGLE_CLIENT_ID ? (
                        selectingGoogleAccount ? (
                            <div>
                                {linking ? (
                                    <p role="status">Linking Google account...</p>
                                ) : (
                                    <GoogleLogin
                                        onSuccess={handleGoogleSuccess}
                                        onError={handleGoogleError}
                                        useOneTap={false}
                                        context="signin"
                                        theme="outline"
                                        size="large"
                                        text="continue_with"
                                    />
                                )}
                                <button
                                    type="button"
                                    className="btn-secondary"
                                    disabled={linking}
                                    onClick={() => setSelectingGoogleAccount(false)}
                                >
                                    Cancel
                                </button>
                            </div>
                        ) : (
                            <button
                                type="button"
                                className="btn-primary"
                                onClick={() => {
                                    setError("");
                                    setSuccess("");
                                    setSelectingGoogleAccount(true);
                                }}
                            >
                                Link Google Account
                            </button>
                        )
                    ) : (
                        <p role="status">
                            Google account linking is currently unavailable.
                        </p>
                    )}
                </div>
            )}

            {success && <p role="status">{success}</p>}
            {error && googleLinked !== null && <p role="alert">{error}</p>}
        </section>
    );
}
