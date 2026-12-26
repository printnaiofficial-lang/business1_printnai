type PasswordEyeProps = {
    visible: boolean;
    onToggle: () => void;
    disabled?: boolean;
};

function PasswordEye({ visible, onToggle, disabled }: PasswordEyeProps) {
    return (
        <button
            type="button"
            className="password-eye"
            onClick={onToggle}
            disabled={disabled}
            aria-label={visible ? "Hide password" : "Show password"}
            aria-pressed={visible}
            style={{
                position: "absolute",
                top: "50%",
                right: 6,
                transform: "translateY(-50%)",
                display: "flex",
                padding: 6,
                border: "none",
                background: "transparent",
                color: "#64748B",
                cursor: "pointer",
            }}
        >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
                <circle cx="12" cy="12" r="3" />
                {visible && <path d="M3 3l18 18" />}
            </svg>
        </button>
    );
}

export default PasswordEye;
