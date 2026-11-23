
import { useState } from "react";

type WelcomeScreenProps = {
    onContinue: (location: {
        latitude: number;
        longitude: number;
    } | null) => void;
};

function WelcomeScreen({ onContinue }: WelcomeScreenProps) {
    const [loading, setLoading] = useState(false);
    const [message, setMessage] = useState("");

    const handleLocationAccess = () => {
        setMessage("");

        if (!navigator.geolocation) {
            setMessage("Your browser does not support location access.");
            return;
        }

        setLoading(true);

        navigator.geolocation.getCurrentPosition(
            (position) => {
                const location = {
                    latitude: position.coords.latitude,
                    longitude: position.coords.longitude,
                };

                setLoading(false);
                onContinue(location);
            },
            (error) => {
                setLoading(false);

                if (error.code === 1) {
                    setMessage("Location permission denied. You can continue without it.");
                    return;
                }

                if (error.code === 2) {
                    setMessage("Your location is unavailable. Please try again.");
                    return;
                }

                setMessage("Location request timed out. Please try again.");
            },
            {
                enableHighAccuracy: true,
                timeout: 15000,
                maximumAge: 60000,
            }
        );
    };

    return (
        <main className="welcome-screen">
            <div className="welcome-content">
                <div className="welcome-logo">
                    <span>🖨️</span>
                    <h1>PrintNAI</h1>
                </div>

                <div className="welcome-illustration">📍</div>

                <h2>Hey there, Welcome to PrintNAI!</h2>

                <p>
                    Allow location access to discover nearby print
                    shops and find the most convenient place to print
                    your documents.
                </p>

                <button
                    type="button"
                    className="welcome-button"
                    onClick={handleLocationAccess}
                    disabled={loading}
                >
                    {loading ? "Detecting location..." : "Grant Location Access"}
                </button>

                {message && (
                    <p role="status" className="location-message">
                        {message}
                    </p>
                )}

                <button
                    type="button"
                    className="welcome-skip"
                    onClick={() => onContinue(null)}
                >
                    Continue without location
                </button>

                <p className="welcome-footer">
                    Your campus printing companion
                </p>
            </div>
        </main>
    );
}

export default WelcomeScreen;
