
import { useState } from "react";

type IntroSlidesProps = {
    onComplete: () => void;
};

const slides = [
    {
        icon: "⚡",
        title: "Fastest Way to Get Your Prints Ready",
        description:
            "Discover nearby professional print shops and choose the most convenient one.",
    },
    {
        icon: "📄",
        title: "Upload Your Document",
        description:
            "Upload your PDF documents and send your print requirements directly to a nearby shop.",
    },
    {
        icon: "🏪",
        title: "Compare and Choose",
        description:
            "Compare printing prices, estimated waiting time, and distance before placing your order.",
    },
];

function IntroSlides({ onComplete }: IntroSlidesProps) {
    const [currentSlide, setCurrentSlide] = useState(0);

    const slide = slides[currentSlide];

    const handleNext = () => {
        if (currentSlide === slides.length - 1) {
            onComplete();
            return;
        }

        setCurrentSlide((previous) => previous + 1);
    };

    return (
        <main className="intro-screen">
            <div className="intro-content">
                <div className="welcome-logo">
                    <span>🖨️</span>
                    <h1>PrintNAI</h1>
                </div>

                <div className="intro-illustration">
                    {slide.icon}
                </div>

                <h2>{slide.title}</h2>

                <p>{slide.description}</p>

                <div className="intro-dots">
                    {slides.map((_, index) => (
                        <span
                            key={index}
                            className={
                                index === currentSlide
                                    ? "intro-dot active"
                                    : "intro-dot"
                            }
                        />
                    ))}
                </div>

                <button
                    type="button"
                    className="welcome-button"
                    onClick={handleNext}
                >
                    {currentSlide === slides.length - 1
                        ? "Get Started"
                        : "Next"}
                </button>

                {currentSlide > 0 && (
                    <button
                        type="button"
                        className="welcome-skip"
                        onClick={() => setCurrentSlide((previous) => previous - 1)}
                    >
                        Back
                    </button>
                )}
            </div>
        </main>
    );
}

export default IntroSlides;
