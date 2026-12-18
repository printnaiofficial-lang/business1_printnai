import { useEffect, useState } from "react";
import { API_BASE_URL } from "../api";

type Props = {
  // Pass the logged-in shop owner's token.
  token: string;
};

export default function PaymentSettings({ token }: Props) {
  const [upiId, setUpiId] = useState("");
  const [savedQrUrl, setSavedQrUrl] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [savingUpi, setSavingUpi] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    async function loadProfile() {
      try {
        const response = await fetch(
          `${API_BASE_URL}/api/shops/profile`,
          {
            headers: { Authorization: `Bearer ${token}` },
          }
        );

        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.message || "Unable to load payment settings.");
        }

        if (!cancelled) {
          setUpiId(data.shop?.upiId ?? data.shop?.upi_id ?? "");
          setSavedQrUrl(
            data.shop?.paymentQrUrl ??
            data.shop?.payment_qr_url ??
            ""
          );
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Unable to load profile."
          );
        }
      }
    }

    if (token) void loadProfile();

    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl("");
      return;
    }

    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);

    return () => URL.revokeObjectURL(url);
  }, [selectedFile]);

  function handleFileChange(file?: File) {
    setError("");
    setMessage("");

    if (!file) {
      setSelectedFile(null);
      return;
    }

    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];

    if (!allowedTypes.includes(file.type)) {
      setError("Choose a JPG, PNG, or WebP image.");
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setError("The QR image must be 5 MB or smaller.");
      return;
    }

    setSelectedFile(file);
  }

  async function saveUpiId() {
    setSavingUpi(true);
    setError("");
    setMessage("");

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/shops/profile/payment-details`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ upiId }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Unable to save UPI ID.");
      }

      setUpiId(data.shop?.upiId ?? upiId.trim());
      setMessage("UPI ID saved successfully.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save UPI ID.");
    } finally {
      setSavingUpi(false);
    }
  }

  async function uploadQr() {
    if (!selectedFile) {
      setError("Choose a QR image first.");
      return;
    }

    setLoading(true);
    setError("");
    setMessage("");

    try {
      const formData = new FormData();
      formData.append("image", selectedFile);

      const response = await fetch(
        `${API_BASE_URL}/api/shops/profile/payment-qr`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
          },
          body: formData,
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "QR upload failed.");
      }

      setSavedQrUrl(data.url ?? data.shop?.paymentQrUrl ?? "");
      setSelectedFile(null);
      setMessage("Payment QR uploaded successfully.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "QR upload failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="mx-auto max-w-xl rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
      <h2 className="text-2xl font-bold text-gray-900">
        Payment Settings
      </h2>
      <p className="mt-1 text-sm text-gray-600">
        Customers will use these details to pay your shop directly.
      </p>

      <label className="mt-6 block text-sm font-semibold text-gray-700">
        UPI ID / VPA
      </label>
      <div className="mt-2 flex flex-col gap-3 sm:flex-row">
        <input
          value={upiId}
          onChange={(event) => setUpiId(event.target.value)}
          placeholder="merchant@bank"
          maxLength={100}
          className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 outline-none focus:border-indigo-600 focus:ring-2 focus:ring-indigo-100"
        />
        <button
          type="button"
          onClick={saveUpiId}
          disabled={savingUpi}
          className="rounded-lg bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          {savingUpi ? "Saving..." : "Save UPI ID"}
        </button>
      </div>

      <label className="mt-6 block text-sm font-semibold text-gray-700">
        Payment QR image
      </label>
      <input
        className="mt-2 block w-full text-sm text-gray-700 file:mr-4 file:rounded-lg file:border-0 file:bg-indigo-50 file:px-4 file:py-2 file:font-semibold file:text-indigo-700"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={(event) => handleFileChange(event.target.files?.[0])}
      />

      {(previewUrl || savedQrUrl) && (
        <div className="mt-4">
          <p className="mb-2 text-sm text-gray-600">
            {previewUrl ? "Preview before upload" : "Currently saved QR"}
          </p>
          <img
            src={
              previewUrl ||
              (savedQrUrl.startsWith("http")
                ? savedQrUrl
                : `${API_BASE_URL}${savedQrUrl}`)
            }
            alt="Shop payment QR code"
            className="h-56 w-56 rounded-xl border border-gray-200 object-contain p-2"
          />
        </div>
      )}

      <button
        type="button"
        onClick={uploadQr}
        disabled={loading || !selectedFile}
        className="mt-4 w-full rounded-lg bg-gray-900 px-4 py-3 font-semibold text-white hover:bg-black disabled:opacity-50"
      >
        {loading ? "Uploading QR..." : "Upload QR Code"}
      </button>

      {message && (
        <p role="status" className="mt-4 rounded-lg bg-green-50 p-3 text-sm text-green-800">
          {message}
        </p>
      )}

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}
    </section>
  );
}
