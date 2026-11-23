
import { useState } from "react";
import "./App.css";

import Login from "./Login";
import Dashboard from "./Dashboard";

import WelcomeScreen from "./onboarding/WelcomeScreen";
import IntroSlides from "./onboarding/IntroSlides";
import NotificationScreen from "./onboarding/NotificationScreen";

type AppStage =
  | "welcome"
  | "login"
  | "intro"
  | "notifications"
  | "dashboard";

function App() {
  const [stage, setStage] = useState<AppStage>(() => {
    return localStorage.getItem("printnai_token")
      ? "login"
      : "welcome";
  });

  function handleAuthentication() {
    console.log("LOGIN SUCCESS: App received authentication");

    const onboardingCompleted =
      localStorage.getItem("printnai_onboarding_completed");

    console.log("Onboarding completed:", onboardingCompleted);

    if (onboardingCompleted === "true") {
      setStage("dashboard");
    } else {
      setStage("intro");
    }
  }

  function handleOnboardingComplete() {
    localStorage.setItem(
      "printnai_onboarding_completed",
      "true"
    );

    setStage("dashboard");
  }

  function handleLogout() {
    localStorage.removeItem("printnai_token");
    setStage("login");
  }

  switch (stage) {
    case "welcome":
      return (
        <WelcomeScreen
          onContinue={() => setStage("login")}
        />
      );

    case "login":
      return (
        <Login
          onAuthenticated={handleAuthentication}
        />
      );

    case "intro":
      return (
        <IntroSlides
          onComplete={() => setStage("notifications")}
        />
      );

    case "notifications":
      return (
        <NotificationScreen
          onComplete={handleOnboardingComplete}
        />
      );

    case "dashboard":
      return (
        <Dashboard
          onLogout={handleLogout}
        />
      );

    default:
      return null;
  }
}

export default App;
