
type NotificationScreenProps = {
    onComplete: () => void;
};

function NotificationScreen({ onComplete }: NotificationScreenProps) {
    const handleEnableNotifications = async () => {
        if (!("Notification" in window)) {
            onComplete();
            return;
        }

        if (Notification.permission === "granted") {
            onComplete();
            return;
        }

        if (Notification.permission === "denied") {
            onComplete();
            return;
        }

        try {
            await Notification.requestPermission();
        } catch (error) {
            console.error("Notification permission error:", error);
        }

        onComplete();
    };

    return (
        <main className="intro-screen">
            <div className="intro-content">
                <div className="welcome-logo">
                    <span>🖨️</span>
                    <h1>PrintNAI</h1>
                </div>

                <div className="intro-illustration">
                    🔔
                </div>

                <h2>Stay Informed on Your Prints</h2>

                <p>
                    Get notified when your print shop accepts your
                    order, starts printing, and marks it ready for
                    collection.
                </p>

                <button
                    type="button"
                    className="welcome-button"
                    onClick={handleEnableNotifications}
                >
                    Set Up Notifications
                </button>

                <button
                    type="button"
                    className="welcome-skip"
                    onClick={onComplete}
                >
                    Maybe Later
                </button>
            </div>
        </main>
    );
}

export default NotificationScreen;
