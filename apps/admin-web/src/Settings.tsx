import {
    useCallback,
    useEffect,
    useState,
    type FormEvent,
} from "react";
import { AdminApiError, adminFetch } from "./api";

type PlatformSettings = {
    supportEmail: string;
    supportPhone: string;
    updatedAt: string | null;
};

type SettingsForm = Pick<PlatformSettings, "supportEmail" | "supportPhone">;

type SettingsProps = {
    onUnauthorized: () => void;
};

const emptyForm: SettingsForm = {
    supportEmail: "",
    supportPhone: "",
};

function Settings({ onUnauthorized }: SettingsProps) {
    const [form, setForm] = useState<SettingsForm>(emptyForm);
    const [baselineForm, setBaselineForm] = useState<SettingsForm>(emptyForm);
    const [hasSavedSettings, setHasSavedSettings] = useState(false);
    const [updatedAt, setUpdatedAt] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [saveError, setSaveError] = useState("");
    const [successMessage, setSuccessMessage] = useState("");
    const [refreshVersion, setRefreshVersion] = useState(0);
    const isDirty =
        form.supportEmail !== baselineForm.supportEmail ||
        form.supportPhone !== baselineForm.supportPhone;

    const loadSettings = useCallback(
        async (signal: AbortSignal) => {
            setLoading(true);
            setLoadError("");
            setSaveError("");
            setSuccessMessage("");

            try {
                const data = await adminFetch<{
                    success: boolean;
                    settings: PlatformSettings | null;
                    message?: string;
                }>("/admin/settings", { signal });

                if (!signal.aborted) {
                    const loadedForm = {
                        supportEmail: data.settings?.supportEmail ?? "",
                        supportPhone: data.settings?.supportPhone ?? "",
                    };
                    setForm(loadedForm);
                    setBaselineForm(loadedForm);
                    setHasSavedSettings(data.settings !== null);
                    setUpdatedAt(data.settings?.updatedAt ?? null);
                }
            } catch (requestError) {
                if (signal.aborted) return;

                if (
                    requestError instanceof AdminApiError &&
                    (requestError.status === 401 || requestError.status === 403)
                ) {
                    onUnauthorized();
                    return;
                }

                setLoadError(
                    requestError instanceof Error
                        ? requestError.message
                        : "Unable to load platform settings"
                );
            } finally {
                if (!signal.aborted) setLoading(false);
            }
        },
        [onUnauthorized]
    );

    useEffect(() => {
        const controller = new AbortController();
        void loadSettings(controller.signal);
        return () => controller.abort();
    }, [loadSettings, refreshVersion]);

    useEffect(() => {
        if (!isDirty) return;

        const handleNavigationClick = (event: MouseEvent) => {
            if (!(event.target instanceof Element)) return;

            const navigationButton = event.target.closest(".sidebar nav button");
            const logoutButton = event.target.closest(".admin-profile button");
            if (!navigationButton && !logoutButton) return;
            if (navigationButton?.classList.contains("active")) return;

            if (!window.confirm("You have unsaved support contact changes. Leave without saving?")) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        };
        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = "";
        };

        // Navigation is controlled by parent-owned buttons, so guard those controls while Settings is mounted.
        document.addEventListener("click", handleNavigationClick, true);
        window.addEventListener("beforeunload", handleBeforeUnload);
        return () => {
            document.removeEventListener("click", handleNavigationClick, true);
            window.removeEventListener("beforeunload", handleBeforeUnload);
        };
    }, [isDirty]);

    const refreshSettings = () => {
        if (
            isDirty &&
            !window.confirm("You have unsaved support contact changes. Discard them and reload settings?")
        ) {
            return;
        }
        setRefreshVersion((version) => version + 1);
    };

    const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setSaving(true);
        setSaveError("");
        setSuccessMessage("");

        try {
            const data = await adminFetch<{
                success: boolean;
                settings: PlatformSettings;
                message?: string;
            }>("/admin/settings", {
                method: "PATCH",
                body: JSON.stringify(form),
            });

            setForm({
                supportEmail: data.settings.supportEmail,
                supportPhone: data.settings.supportPhone,
            });
            setBaselineForm({
                supportEmail: data.settings.supportEmail,
                supportPhone: data.settings.supportPhone,
            });
            setHasSavedSettings(true);
            setUpdatedAt(data.settings.updatedAt);
            setSuccessMessage("Support contact settings saved.");
        } catch (requestError) {
            if (
                requestError instanceof AdminApiError &&
                (requestError.status === 401 || requestError.status === 403)
            ) {
                onUnauthorized();
                return;
            }

            setSaveError(
                requestError instanceof Error
                    ? requestError.message
                    : "Unable to save platform settings"
            );
        } finally {
            setSaving(false);
        }
    };

    return (
        <section className="settings-management" aria-labelledby="settings-title">
            <div className="settings-header">
                <div>
                    <h2 id="settings-title">Platform Settings</h2>
                    <p>Manage the support contact details shown to administrators.</p>
                </div>
                <button
                    className="secondary-button"
                    type="button"
                    disabled={loading || saving}
                    onClick={refreshSettings}
                >
                    {loading ? "Loading..." : "Refresh"}
                </button>
            </div>

            {loadError && (
                <div className="settings-error" role="alert">
                    <p>{loadError}</p>
                    <button
                        className="secondary-button"
                        type="button"
                        onClick={refreshSettings}
                    >
                        Retry
                    </button>
                </div>
            )}

            {isDirty && (
                <p className="settings-warning" role="status">
                    You have unsaved support contact changes. Save before leaving to keep them.
                </p>
            )}

            {loading ? (
                <p className="settings-loading" role="status">
                    Loading platform settings...
                </p>
            ) : loadError ? null : (
                <div className="settings-grid">
                    <form className="settings-card" onSubmit={handleSubmit}>
                        <div className="settings-card-heading">
                            <h3>Support contacts</h3>
                            <p>
                                Optional contact details. Leave a field blank to clear it.
                            </p>
                        </div>

                        {!hasSavedSettings && (
                            <p className="settings-empty-note">
                                No support contacts have been saved yet.
                            </p>
                        )}

                        <label className="settings-field">
                            <span>Support email</span>
                            <input
                                type="email"
                                autoComplete="email"
                                maxLength={254}
                                disabled={saving}
                                value={form.supportEmail}
                                onChange={(event) => {
                                    setForm((current) => ({
                                        ...current,
                                        supportEmail: event.target.value,
                                    }));
                                    setSaveError("");
                                    setSuccessMessage("");
                                }}
                                placeholder="support@example.com"
                            />
                        </label>

                        <label className="settings-field">
                            <span>Support phone</span>
                            <input
                                type="tel"
                                autoComplete="tel"
                                maxLength={32}
                                disabled={saving}
                                value={form.supportPhone}
                                onChange={(event) => {
                                    setForm((current) => ({
                                        ...current,
                                        supportPhone: event.target.value,
                                    }));
                                    setSaveError("");
                                    setSuccessMessage("");
                                }}
                                placeholder="Optional phone number"
                            />
                            <small>
                                Include a country code when applicable; 7-15 digits are
                                accepted.
                            </small>
                        </label>

                        {saveError && (
                            <p className="settings-inline-error" role="alert">
                                {saveError}
                            </p>
                        )}
                        {successMessage && (
                            <p className="settings-success" role="status">
                                {successMessage}
                            </p>
                        )}

                        <div className="settings-card-footer">
                            <span>
                                {updatedAt
                                    ? `Last saved ${new Date(updatedAt).toLocaleString()}`
                                    : "Not saved"}
                            </span>
                            <button
                                className="primary-button"
                                type="submit"
                                disabled={loading || saving}
                            >
                                {saving ? "Saving..." : "Save changes"}
                            </button>
                        </div>
                    </form>

                    <section className="settings-card settings-security">
                        <div className="settings-card-heading">
                            <h3>Security</h3>
                            <p>Authentication settings are managed outside this page.</p>
                        </div>
                        <p>
                            Administrator access uses Google sign-in and the existing
                            server-side admin authorization checks.
                        </p>
                        <p>
                            Passwords, tokens, API keys, and server credentials are not
                            displayed or editable here.
                        </p>
                    </section>
                </div>
            )}
        </section>
    );
}

export default Settings;
