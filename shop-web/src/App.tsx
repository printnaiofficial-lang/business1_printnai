import {

  useCallback,

  useEffect,

  useMemo,
  useRef,

  useState,

} from "react";
import { io } from "socket.io-client";
import {
  bindShopRealtimeSocket,
  manageSocketReconnection,
} from "./socketReconnect";

import "./App.css";


import PasswordEye from "./PasswordEye";

const API_BASE = (
  import.meta.env.VITE_API_BASE_URL || "http://localhost:5000"
).replace(/\/+$/, "");

//* ============================================================*

//* TYPES*

//* ============================================================*

type OrderStatus =
  | "pending"
  | "placed"
  | "accepted"
  | "awaiting_payment"
  | "payment_submitted"
  | "confirmed"
  | "printing"
  | "ready"
  | "collected"
  | "cancelled"
  | "rejected"
  | "failed"
  | "expired";

interface Order {

  id?: string;

  orderNumber?: string;

  //* Legacy compatibility*

  _id?: string;

  orderId?: string;

  customerId?: string;

  customerName?: string;

  customerEmail?: string;

  customerPhone?: string;

  shopId?: string;

  shopName?: string;

  fileId?: string;

  fileName?: string;

  fileUrl?: string;

  status: OrderStatus;

  copies?: number;

  pages?: number;

  totalPages?: number;

  color?: boolean;

  colorMode?: string;

  doubleSided?: boolean;

  sides?: string;

  paperSize?: string;

  printType?: string;

  pageSelection?: string;

  customPages?: string;

  colorPages?: string;

  bwPages?: string;

  pagesPerSide?: number;

  totalAmount?: number;
  price?: number;
  finalPrice?: number;
  estimatedTimeMinutes?: number;
  estimateStatus?: "pending" | "sent";
  estimateNote?: string;
  paymentQrUrl?: string;
  paymentUpiId?: string;
  paymentStatus?:
  | "not_submitted"
  | "pending_verification"
  | "verified"
  | "rejected";
  paymentUtr?: string;
  paymentMethod?: "upi_direct" | "razorpay";
  paymentSubmittedAt?: string;
  paymentRejectionReason?: string;
  createdAt?: string;

  updatedAt?: string;

  acceptedAt?: string;

  completionDeadline?: string;

  completedAt?: string;

  expirationDeadline?: string;


}

interface TimerInfo {

  label: string;

  time: string;

  type: "normal" | "grace" | "expired" | "none";

}


//* ============================================================*

//* HELPERS*

//* ============================================================*

const getOrderId = (order: Order): string => {

  return (

    order.id ||

    order._id ||

    order.orderId ||

    ""

  );

};

const getOrderNumber = (order: Order): string => {

  return (

    order.orderNumber ||

    order.orderId ||

    (order.id

      ? String(order.id)

        .slice(-8)

        .toUpperCase()

      : order._id

        ? String(order._id)

          .slice(-8)

          .toUpperCase()

        : "UNKNOWN")

  );

};

//* ============================================================*

//* APP*

//* ============================================================*

function App() {

  const [orders, setOrders] = useState<Order[]>([]);
  const knownOrderIdsRef = useRef<Set<string> | null>(null);

  const [loading, setLoading] =

    useState(true);

  const [message, setMessage] =

    useState("");
  const [activeTab, setActiveTab] = useState<
    "orders" | "history" | "settings"
  >("orders");
  const [currentTime, setCurrentTime] =

    useState(Date.now());

  const [

    downloadingOrderId,

    setDownloadingOrderId,

  ] = useState<string | null>(null);

  const [historyDate, setHistoryDate] =

    useState("");

  const [

    updatingOrderId,

    setUpdatingOrderId,

  ] = useState<string | null>(null);
  // Quotation form state
  const [quotingOrderId, setQuotingOrderId] =
    useState<string | null>(null);

  const [quotePrice, setQuotePrice] =
    useState("");

  const [quoteMinutes, setQuoteMinutes] =
    useState("10");

  const [quoteNote, setQuoteNote] =
    useState("");

  const [isAuthenticated, setIsAuthenticated] = useState(() =>

    Boolean(

      localStorage.getItem("printnai_shop_token") ||

      localStorage.getItem("token") ||

      localStorage.getItem("accessToken")

    )

  );

  const [loginEmail, setLoginEmail] = useState("");

  const [loginPassword, setLoginPassword] = useState("");

  const [loginLoading, setLoginLoading] = useState(false);
  const [loginPasswordVisible, setLoginPasswordVisible] = useState(false);

  const [loginError, setLoginError] = useState("");
  const [isRegistering, setIsRegistering] = useState(false);
  const [registrationLoading, setRegistrationLoading] = useState(false);
  const [registrationError, setRegistrationError] = useState("");
  const [registrationMessage, setRegistrationMessage] = useState("");
  const [registrationName, setRegistrationName] = useState("");
  const [registrationEmail, setRegistrationEmail] = useState("");
  const [registrationPhone, setRegistrationPhone] = useState("");
  const [registrationPassword, setRegistrationPassword] = useState("");
  const [registrationShopName, setRegistrationShopName] = useState("");
  const [registrationAddress, setRegistrationAddress] = useState("");
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationError, setLocationError] = useState("");
  const [shopLocation, setShopLocation] = useState<{
    latitude: number | null;
    longitude: number | null;
  }>({
    latitude: null,
    longitude: null,
  });

  // Shop profile and payment settings
  const [shopName, setShopName] = useState("");
  const [shopAddress, setShopAddress] = useState("");
  const [upiId, setUpiId] = useState("");
  const [paymentQrUrl, setPaymentQrUrl] = useState("");
  const [qrFile, setQrFile] = useState<File | null>(null);
  const [qrPreview, setQrPreview] = useState("");
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [qrUploading, setQrUploading] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [settingsMessage, setSettingsMessage] = useState("");
  const [isSoundMuted, setIsSoundMuted] = useState(false);
  const isSoundMutedRef = useRef(false);
  const [showOwnerVerifyModal, setShowOwnerVerifyModal] = useState(false);
  const [ownerPassword, setOwnerPassword] = useState("");
  const [ownerVerifyError, setOwnerVerifyError] = useState("");
  const [ownerVerified, setOwnerVerified] = useState(false);
  const [ownerVerifying, setOwnerVerifying] = useState(false);
  const [ownerVerificationToken, setOwnerVerificationToken] = useState("");
  const [ownerVerificationExpiresAt, setOwnerVerificationExpiresAt] = useState<number | null>(null);


  async function verifyShopOwner() {
    try {
      setOwnerVerifying(true);
      setOwnerVerificationExpiresAt(Date.now() + 5 * 60 * 1000);
      setOwnerVerifyError("");


      const token = getToken();

      if (!token) {
        setOwnerVerifyError("Please log in again.");
        return;
      }

      const response = await fetch(
        `${API_BASE}/api/auth/verify-owner`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            password: ownerPassword,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        setOwnerVerifyError(data.message || "Owner verification failed.");
        return;
      }

      if (!data.verificationToken) {
        setOwnerVerifyError("Verification token was not returned by the server.");
        return;
      }

      setOwnerVerificationToken(data.verificationToken);
      setOwnerVerified(true);
      setShowOwnerVerifyModal(false);
      setOwnerPassword("");
      setActiveTab("settings");
    } catch (error) {
      console.error("Owner verification error:", error);
      setOwnerVerifyError("Unable to verify. Please try again.");
    } finally {
      setOwnerVerifying(false);
    }
  }

  const loadShopProfile = useCallback(async () => {
    const token = getToken();
    if (!token) return;

    setSettingsLoading(true);
    setSettingsError("");

    try {
      const response = await fetch(`${API_BASE}/api/shops/profile`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data?.message || "Could not load shop profile.");
      }

      const shop = data.shop ?? data;

      setShopName(shop.name ?? "");
      setShopAddress(shop.address ?? "");
      setUpiId(shop.upiId ?? shop.upi_id ?? "");
      setPaymentQrUrl(shop.paymentQrUrl ?? shop.payment_qr_url ?? "");

      if (
        typeof shop.latitude === "number" &&
        typeof shop.longitude === "number"
      ) {
        setShopLocation({
          latitude: shop.latitude,
          longitude: shop.longitude,
        });
      }
    } catch (error) {
      setSettingsError(
        error instanceof Error
          ? error.message
          : "Could not load shop profile."
      );
    } finally {
      setSettingsLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!ownerVerificationExpiresAt) return;

    const remainingTime =
      ownerVerificationExpiresAt - Date.now();

    if (remainingTime <= 0) {
      setOwnerVerificationToken("");
      setOwnerVerificationExpiresAt(null);
      setOwnerVerified(false);
      setActiveTab("orders");
      return;
    }

    const timer = window.setTimeout(() => {
      setOwnerVerificationToken("");
      setOwnerVerificationExpiresAt(null);
      setOwnerVerified(false);
      setActiveTab("orders");
    }, remainingTime);

    return () => window.clearTimeout(timer);
  }, [ownerVerificationExpiresAt]);
  useEffect(() => {
    if (isAuthenticated && activeTab === "settings") void loadShopProfile();
  }, [isAuthenticated, activeTab, loadShopProfile]);

  const handleSavePaymentSettings = async (


    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();
    setSettingsSaving(true);
    setSettingsError("");
    setSettingsMessage("");

    try {
      const token = getToken();
      if (!token) throw new Error("Please sign in again.");


      // Save shop name and address through the shop profile endpoint.
      const profileResponse = await fetch(`${API_BASE}/api/shops/profile`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          ...getOwnerVerificationHeaders(),
        },
        body: JSON.stringify({
          name: shopName.trim(),
          address: shopAddress.trim(),
        }),
      });


      const profileData = await profileResponse.json();
      if (!profileResponse.ok) {
        throw new Error(
          profileData?.message || "Could not save shop profile."
        );
      }

      // Save the UPI ID once through its dedicated endpoint.
      const paymentResponse = await fetch(
        `${API_BASE}/api/shops/profile/payment-details`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            ...getOwnerVerificationHeaders(),
          },
          body: JSON.stringify({ upiId: upiId.trim() }),
        }
      );

      const paymentData = await paymentResponse.json();
      if (!paymentResponse.ok) {
        throw new Error(
          paymentData?.message || "Could not save UPI ID."
        );
      }

      setSettingsMessage("Shop profile and payment settings saved successfully.");
    } catch (error) {
      setSettingsError(
        error instanceof Error
          ? error.message
          : "Could not save payment settings."
      );
    } finally {
      setSettingsSaving(false);
    }
  };

  const handleQrFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    setSettingsError("");
    if (!file) { setQrFile(null); setQrPreview(""); return; }
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setSettingsError("Choose a PNG, JPG, or WebP image.");
      event.target.value = "";
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setSettingsError("QR image must be 5 MB or smaller.");
      event.target.value = "";
      return;
    }
    setQrFile(file);
    setQrPreview(URL.createObjectURL(file));
  };

  const handleUploadQr = async () => {
    if (!qrFile) { setSettingsError("Select a QR image first."); return; }
    setQrUploading(true);
    setSettingsError("");
    setSettingsMessage("");
    try {
      const token = getToken();
      if (!token) throw new Error("Please sign in again.");
      const formData = new FormData();
      formData.append("image", qrFile);
      const response = await fetch(`${API_BASE}/api/shops/profile/payment-qr`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.message || "QR upload failed.");
      const returnedShop = data.shop;
      const returnedUrl = data.url ?? returnedShop?.paymentQrUrl ?? returnedShop?.payment_qr_url;
      if (returnedUrl) setPaymentQrUrl(returnedUrl);
      setQrFile(null);
      setQrPreview("");
      setSettingsMessage("Payment QR code uploaded successfully.");
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : "QR upload failed.");
    } finally {
      setQrUploading(false);
    }
  };

  const handleUseCurrentLocation = () => {
    setLocationError("");
    setMessage("");

    if (!navigator.geolocation) {
      setLocationError(
        "Your browser does not support location access."
      );
      return;
    }

    const token = getToken();

    if (!token) {
      setLocationError("Please sign in again to save your shop location.");
      return;
    }

    setLocationLoading(true);

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const latitude = position.coords.latitude;
          const longitude = position.coords.longitude;

          const response = await fetch(
            `${API_BASE}/api/shops/profile/location`,
            {
              method: "PATCH",
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ latitude, longitude }),
            }
          );

          const data = await response.json();

          if (!response.ok) {
            throw new Error(
              data?.message || "Failed to save shop location."
            );
          }

          setShopLocation({ latitude, longitude });
          setMessage("Shop location saved successfully.");

        } catch (error) {
          setLocationError(
            error instanceof Error
              ? error.message
              : "Unable to save shop location."
          );
        } finally {
          setLocationLoading(false);
        }
      },
      (error) => {
        const errors: Record<number, string> = {
          1: "Location permission denied. Allow location access in your browser.",
          2: "Your current location is unavailable.",
          3: "Location request timed out. Please try again.",
        };

        setLocationError(
          errors[error.code] ?? "Unable to retrieve your location."
        );
        setLocationLoading(false);
      },
      {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 0,
      }
    );
  };
  //* ==========================================================*

  //* AUTH TOKEN*

  //* ==========================================================*

  function getToken() {

    return (

      localStorage.getItem(

        "printnai_shop_token"

      ) ||

      localStorage.getItem("token") ||

      localStorage.getItem("accessToken") ||

      ""

    );

  }
  const getOwnerVerificationHeaders = (): Record<string, string> => {
    if (!ownerVerificationToken) {
      throw new Error("Please verify your owner password again.");
    }

    return {
      "x-owner-verification": ownerVerificationToken,
    };
  };
  const handleLogin = async (

    event: React.FormEvent<HTMLFormElement>

  ) => {

    event.preventDefault();

    setLoginLoading(true);

    setLoginError("");

    try {

      const response = await fetch(

        `${API_BASE}/api/auth/login`,

        {

          method: "POST",

          headers: {

            "Content-Type": "application/json",

          },

          body: JSON.stringify({

            email: loginEmail.trim(),

            password: loginPassword,

          }),

        }

      );


      const data = await response.json();

      if (!response.ok) {

        throw new Error(data.message || "Login failed.");

      }

      if (data.user?.role !== "shop_owner") {

        throw new Error("Shop owner account required.");

      }

      if (!data.token) {

        throw new Error("The server did not return a token.");

      }

      localStorage.setItem("printnai_shop_token", data.token);

      localStorage.removeItem("token");

      localStorage.removeItem("accessToken");

      setLoginPassword("");

      setIsAuthenticated(true);

      await loadOrders();

    } catch (error) {

      localStorage.removeItem("printnai_shop_token");

      setIsAuthenticated(false);

      setLoginError(

        error instanceof Error

          ? error.message

          : "Unable to log in."

      );

    } finally {

      setLoginLoading(false);

    }

  };

  //* ==========================================================*

  const handleShopRegistration = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setRegistrationLoading(true);
    setRegistrationError("");
    setRegistrationMessage("");

    try {
      const response = await fetch(`${API_BASE}/api/auth/register-shop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },

        body: JSON.stringify({
          ownerName: registrationName.trim(),
          email: registrationEmail.trim(),
          phone: registrationPhone.trim(),
          password: registrationPassword,
          shopName: registrationShopName.trim(),
          address: registrationAddress.trim(),
        }),

      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "Shop registration failed.");

      setRegistrationMessage(data.message || "Registration successful. Please sign in.");
      setLoginEmail(registrationEmail.trim());
      setLoginPassword("");
      setRegistrationPassword("");
      setIsRegistering(false);
    } catch (error) {
      setRegistrationError(error instanceof Error ? error.message : "Unable to register shop.");
    } finally {
      setRegistrationLoading(false);
    }
  };

  const handleLogout = useCallback(() => {
    localStorage.removeItem("printnai_shop_token");
    localStorage.removeItem("token");
    localStorage.removeItem("accessToken");

    // Clear owner verification
    setOwnerVerificationToken("");
    setOwnerVerified(false);
    setShowOwnerVerifyModal(false);
    setOwnerPassword("");
    setLoginPassword("");

    // Clear shop data
    setOrders([]);
    setMessage("");
    setIsAuthenticated(false);
  }, []);

  //* LOAD SHOP ORDERS*

  //* ==========================================================*

  const loadOrders = useCallback(

    async () => {

      try {

        setLoading(true);

        setMessage("");

        const token = getToken();

        if (!token) {

          setOrders([]);

          setMessage(

            "Shop authentication token not found."

          );

          return;

        }

        const response = await fetch(

          `${API_BASE}/api/shop/orders`,

          {

            method: "GET",

            headers: {

              Authorization:

                `Bearer ${token}`,

              "Content-Type":

                "application/json",

            },

          }

        );

        const data =

          await response.json();

        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            localStorage.removeItem("printnai_shop_token");
            localStorage.removeItem("token");
            localStorage.removeItem("accessToken");
            setIsAuthenticated(false);
            setOrders([]);
            setMessage("");
            return;
          }
          throw new Error(
            data?.message ||
            "Failed to load shop orders."
          );
        }

        const loadedOrders =

          Array.isArray(data)

            ? data

            : Array.isArray(data.orders)

              ? data.orders

              : Array.isArray(data.data)

                ? data.data

                : [];


        const currentIds = new Set<string>(
          loadedOrders.map((order: Order) => String(order.id))
        );

        const previousIds = knownOrderIdsRef.current;

        if (previousIds === null) {
          // First load: remember existing orders without making a sound.
          knownOrderIdsRef.current = currentIds;
        } else {
          const newOrders = loadedOrders.filter(
            (order: Order) => !previousIds.has(String(order.id))
          );

          // Remember the latest order list before announcing.
          knownOrderIdsRef.current = currentIds;

          if (newOrders.length > 0) {
            if (!isSoundMutedRef.current) {
              void announceNewOrder(
                newOrders[0].orderNumber,
                isSoundMutedRef.current
              );
            }
          }

        }

        setOrders(loadedOrders);



      } catch (error) {

        console.error(

          "Load orders error:",

          error

        );

        setOrders([]);

        setMessage(

          error instanceof Error

            ? error.message

            : "Failed to load orders."

        );

      } finally {

        setLoading(false);

      }

    },

    []

  );


  const toggleSound = async () => {
    const nextMutedState = !isSoundMutedRef.current;

    isSoundMutedRef.current = nextMutedState;
    setIsSoundMuted(nextMutedState);

    if (!nextMutedState) {
      await unlockNotificationAudio();
    }
  };

  //* ==========================================================*

  //* INITIAL LOAD*

  //* ==========================================================*

  useEffect(() => {

    loadOrders();

  }, [loadOrders]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const readSocketToken = () =>
      localStorage.getItem("printnai_shop_token") ||
      localStorage.getItem("token") ||
      localStorage.getItem("accessToken") ||
      "";
    const token = readSocketToken();
    if (!token) return;
    const socket = io(API_BASE, {
      auth: (callback) => callback({ token: readSocketToken() }),
      withCredentials: false,
      reconnection: false,
    });
    const cleanupShopSocket = bindShopRealtimeSocket(socket, () => { void loadOrders(); });
    const stopSocketReconnection = manageSocketReconnection(
      socket,
      readSocketToken,
      { onAuthenticationRejected: handleLogout }
    );
    return () => {
      cleanupShopSocket();
      stopSocketReconnection();
    };
  }, [isAuthenticated, loadOrders, handleLogout]);

  //* ==========================================================*

  //* AUTO REFRESH*

  //* ==========================================================*

  useEffect(() => {

    const interval = setInterval(() => {

      loadOrders();

    }, 15000);

    return () => {

      clearInterval(interval);

    };

  }, [loadOrders]);

  //* ==========================================================*

  //* COUNTDOWN CLOCK*

  //* ==========================================================*

  useEffect(() => {

    const interval = setInterval(() => {

      setCurrentTime(Date.now());

    }, 1000);

    return () => {

      clearInterval(interval);

    };

  }, []);

  //* ==========================================================*

  //* DOWNLOAD DOCUMENT*

  //* ==========================================================*

  const downloadDocument = async (

    order: Order

  ) => {

    try {

      const orderId = getOrderId(order);

      if (!orderId) {

        throw new Error(

          "Order ID is missing."

        );

      }

      setDownloadingOrderId(orderId);

      setMessage("");

      const token = getToken();

      if (!token) {

        throw new Error(

          "Shop authentication token not found."

        );

      }

      console.log(

        "================================"

      );

      console.log(

        "PRINTNAI DOCUMENT DOWNLOAD"

      );

      console.log(

        "Order ID:",

        orderId

      );

      console.log(

        "File:",

        order.fileName

      );

      console.log(

        "================================"

      );


      const url =

        `${API_BASE}/api/shop/orders/${orderId}/file`;

      console.log(

        "DOWNLOAD URL:",

        url

      );

      const response = await fetch(

        url,

        {

          method: "GET",

          headers: {

            Authorization:

              `Bearer ${token}`,

          },

        }

      );

      console.log(

        "Download HTTP status:",

        response.status

      );

      if (!response.ok) {

        let errorMessage =

          "Unable to download document.";

        try {

          const data =

            await response.json();

          console.error(

            "Download backend error:",

            data

          );

          if (data?.message) {

            errorMessage =

              data.message;

          }

        } catch {

          console.error(

            "Download response was not JSON."

          );

        }

        throw new Error(

          errorMessage

        );

      }

      const blob =

        await response.blob();

      console.log(

        "Downloaded file size:",

        blob.size,

        "bytes"

      );

      if (blob.size === 0) {

        throw new Error(

          "The downloaded document is empty."

        );

      }

      const downloadUrl =

        window.URL.createObjectURL(

          blob

        );

      const anchor =

        document.createElement("a");

      anchor.href = downloadUrl;

      anchor.download =

        order.fileName ||

        `printnai-${orderId}.pdf`;

      document.body.appendChild(

        anchor

      );

      anchor.click();

      anchor.remove();

      window.URL.revokeObjectURL(

        downloadUrl

      );

      console.log(

        "Document download successful."

      );

    } catch (error) {

      console.error(

        "Download error:",

        error

      );

      setMessage(

        error instanceof Error

          ? error.message

          : "Unable to download document."

      );

    } finally {

      setDownloadingOrderId(null);

    }

  };

  //* ==========================================================*

  //* UPDATE ORDER STATUS*

  //* ==========================================================*

  const updateStatus = async (

    orderId: string,

    status: OrderStatus

  ) => {

    try {

      setMessage("");

      if (!orderId) {

        throw new Error(

          "Order ID is missing."

        );

      }

      const token = getToken();

      if (!token) {

        throw new Error(

          "Authentication required."

        );

      }

      setUpdatingOrderId(orderId);

      console.log(

        "================================"

      );

      console.log(

        "PRINTNAI STATUS UPDATE"

      );

      console.log(

        "Order ID:",

        orderId

      );

      console.log(

        "New status:",

        status

      );

      console.log(

        "================================"

      );

      const url =

        `${API_BASE}/api/shop/orders/${orderId}/status`;

      console.log(

        "PATCH URL:",

        url

      );

      const response =

        await fetch(url, {

          method: "PATCH",

          headers: {

            Authorization:

              `Bearer ${token}`,

            "Content-Type":

              "application/json",

          },

          body: JSON.stringify({

            status,

          }),

        });

      console.log(

        "HTTP status:",

        response.status

      );

      const data =

        await response.json();

      console.log(

        "Backend response:",

        data

      );

      if (!response.ok) {

        throw new Error(

          data?.message ||

          "Failed to update order status."

        );

      }

      console.log(

        "STATUS UPDATE SUCCESS:",

        data?.order?.status

      );


      await loadOrders();

    } catch (error) {

      console.error(

        "Update status error:",

        error

      );

      setMessage(

        error instanceof Error

          ? error.message

          : "Failed to update order status."

      );

    } finally {

      setUpdatingOrderId(null);

    }

  };
  const verifyPayment = async (order: Order) => {
    try {
      setMessage("");

      const orderId = getOrderId(order);
      if (!orderId) {
        throw new Error("Order ID is missing.");
      }

      const token = getToken();

      if (!token) {
        throw new Error("Authentication required.");
      }

      setUpdatingOrderId(orderId);

      let verificationMethod: "customer_utr" | "manual_off_platform";
      let evidenceReference: string;
      if (order.paymentStatus === "pending_verification" || order.status === "payment_submitted") {
        verificationMethod = "customer_utr";
        evidenceReference = order.paymentUtr?.trim() ?? "";
        if (!evidenceReference) {
          throw new Error("The customer has not submitted a payment reference.");
        }
      } else {
        verificationMethod = "manual_off_platform";
        const reference = window.prompt(
          "After confirming the payment in your merchant app or bank account, enter its transaction reference:",
        );
        if (reference === null) {
          setUpdatingOrderId(null);
          return;
        }
        evidenceReference = reference.trim();
        if (evidenceReference.length < 4 || evidenceReference.length > 120) {
          throw new Error("Enter a merchant transaction reference (4–120 characters).");
        }
      }

      const response = await fetch(
        `${API_BASE}/api/shops/orders/${encodeURIComponent(orderId)}/verify-payment`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ verificationMethod, evidenceReference }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(
          data?.message || "Payment verification failed."
        );
      }

      setMessage("Payment verified. Order confirmed successfully.");

      await loadOrders();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Unable to verify payment."
      );
    } finally {
      setUpdatingOrderId(null);
    }
  };

  const rejectUpiClaim = async (order: Order) => {
    const orderId = getOrderId(order);
    const utr = order.paymentUtr?.trim() ?? "";
    if (!orderId || !utr) return;
    const rejectionReason = window.prompt("Tell the customer why this UPI claim was rejected (5–500 characters):")?.trim();
    if (!rejectionReason) return;
    if (rejectionReason.length < 5 || rejectionReason.length > 500) {
      setMessage("Enter a rejection reason between 5 and 500 characters.");
      return;
    }
    try {
      setUpdatingOrderId(orderId);
      const token = getToken();
      if (!token) {
        throw new Error("Authentication required. Please log in again.");
      }
      const response = await fetch(`${API_BASE}/api/shops/orders/${encodeURIComponent(orderId)}/verify-payment`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ verificationMethod: "reject_customer_utr", evidenceReference: utr, rejectionReason }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.message || "Unable to reject UPI claim.");
      setMessage("UPI claim rejected. The customer can submit a new claim.");
      await loadOrders();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to reject UPI claim.");
    } finally {
      setUpdatingOrderId(null);
    }
  };

  const sendQuotation = async (orderId: string) => {
    try {
      setMessage("");

      // 1. Validate authentication
      const token = getToken();

      if (!token) {
        throw new Error("Authentication required.");
      }

      if (!orderId) {
        throw new Error("Order ID is missing.");
      }

      // 2. Convert form values to numbers
      const price = Number(quotePrice);
      const estimatedTimeMinutes = Number(quoteMinutes);

      // 3. Validate quotation price
      if (
        !quotePrice.trim() ||
        !Number.isFinite(price) ||
        price < 1
      ) {
        throw new Error("Enter a valid quotation price of at least ₹1.");
      }

      // 4. Validate estimated printing time
      if (
        !quoteMinutes.trim() ||
        !Number.isInteger(estimatedTimeMinutes) ||
        estimatedTimeMinutes < 1 ||
        estimatedTimeMinutes > 1440
      ) {
        throw new Error(
          "Enter an estimated time between 1 and 1440 minutes."
        );
      }

      // 5. Validate optional note
      if (quoteNote.length > 300) {
        throw new Error(
          "The quotation note must be 300 characters or fewer."
        );
      }

      setUpdatingOrderId(orderId);

      // 6. Send quotation to backend
      const response = await fetch(
        `${API_BASE}/api/shop/orders/${encodeURIComponent(orderId)}/quote`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            price,
            estimatedTimeMinutes,
            note: quoteNote.trim(),
          }),
        }
      );

      // 7. Read the backend response before using it
      const data = await response.json();

      console.log("Quotation HTTP status:", response.status);
      console.log("Quotation response:", data);
      console.log(
        "Estimated printing time sent:",
        estimatedTimeMinutes
      );

      // 8. Handle backend errors
      if (!response.ok) {
        throw new Error(
          data?.message || "Failed to send quotation."
        );
      }

      // 9. Confirm the quotation was submitted
      setMessage("Quotation sent to the customer.");

      // 10. Clear the quotation form
      setQuotePrice("");
      setQuoteMinutes("10");
      setQuoteNote("");
      setQuotingOrderId(null);

      // 11. Reload orders from the backend
      await loadOrders();
    } catch (error) {
      console.error("Send quotation error:", error);

      setMessage(
        error instanceof Error
          ? error.message
          : "Failed to send quotation."
      );
    } finally {
      setUpdatingOrderId(null);
    }
  };

  //* ==========================================================*

  //* TIMER*

  //* ==========================================================*

  const getTimer = (

    order: Order

  ): TimerInfo => {

    if (

      order.status !==

      "accepted" &&

      order.status !==

      "printing"

    ) {

      return {

        label: "",

        time: "",

        type: "none",

      };

    }

    if (

      !order.completionDeadline

    ) {

      return {

        label:

          "Timer unavailable",

        time: "--:--",

        type: "none",

      };

    }

    const deadline =

      new Date(

        order.completionDeadline

      ).getTime();

    if (

      Number.isNaN(deadline)

    ) {

      return {

        label:

          "Timer unavailable",

        time: "--:--",

        type: "none",

      };

    }

    const remaining =

      deadline -

      currentTime;

    //* ========================================================*

    //* NORMAL 10 MINUTES*

    //* ========================================================*

    if (remaining > 0) {

      const totalSeconds =

        Math.floor(

          remaining / 1000

        );

      const minutes =

        Math.floor(

          totalSeconds / 60

        );

      const seconds =

        totalSeconds % 60;

      return {

        label: "Target time",

        time:

          `${String(

            minutes

          ).padStart(2, "0")}:` +

          `${String(

            seconds

          ).padStart(2, "0")}`,

        type: "normal",

      };

    }

    //* ========================================================*

    //* 5 MINUTE GRACE PERIOD*

    //* ========================================================*

    const graceEnd =

      deadline +

      5 * 60 * 1000;

    const graceRemaining =

      graceEnd -

      currentTime;

    if (

      graceRemaining > 0

    ) {

      const totalSeconds =

        Math.floor(

          graceRemaining / 1000

        );

      const minutes =

        Math.floor(

          totalSeconds / 60

        );

      const seconds =

        totalSeconds % 60;

      return {

        label:

          "Grace period",

        time:

          `${String(

            minutes

          ).padStart(2, "0")}:` +

          `${String(

            seconds

          ).padStart(2, "0")}`,

        type: "grace",

      };

    }

    //* ========================================================*

    //* 15 MINUTES TOTAL = EXPIRED*

    //* ========================================================*

    return {

      label:

        "Order expired",

      time: "00:00",

      type: "expired",

    };

  };

  //* ==========================================================*

  //* ORDER GROUPS*

  //* ==========================================================*

  const newOrders =

    useMemo(() => {

      return orders.filter(

        (order) =>

          order.status ===

          "placed" ||

          order.status ===

          "pending"

      );

    }, [orders]);

  const preparingOrders = useMemo(() => {
    return orders.filter(
      (order) =>
        order.status === "confirmed" ||
        order.status === "accepted" ||
        order.status === "printing"
    );
  }, [orders]);

  const readyOrders =

    useMemo(() => {

      return orders.filter(

        (order) =>

          order.status ===

          "ready"

      );

    }, [orders]);

  const expiredOrders =

    useMemo(() => {

      return orders.filter(

        (order) =>

          order.status ===

          "expired"

      );

    }, [orders]);

  const collectedOrders =

    useMemo(() => {

      return orders.filter(

        (order) =>

          order.status ===

          "collected"

      );

    }, [orders]);

  //* ==========================================================*

  //* HISTORY FILTER*

  //* ==========================================================*

  const filteredHistory =

    useMemo(() => {

      if (!historyDate) {

        return collectedOrders;

      }

      return collectedOrders.filter(

        (order) => {

          const date =

            order.completedAt ||

            order.updatedAt ||

            order.createdAt;

          if (!date) {

            return false;

          }

          const orderDate =

            new Date(date)

              .toISOString()

              .split("T")[0];

          return (

            orderDate ===

            historyDate

          );

        }

      );

    }, [

      collectedOrders,

      historyDate,

    ]);


  //* ==========================================================*

  //* STATISTICS*

  //* ==========================================================*

  const activeCount =

    newOrders.length +

    preparingOrders.length +

    readyOrders.length;

  //* ==========================================================*

  //* SAFE ORDER KEY*

  //* ==========================================================*

  const getOrderKey = (

    order: Order,

    index: number

  ) => {

    return (

      getOrderId(order) ||

      `order-${index}`

    );

  };

  //* ==========================================================*

  //* ORDER CARD*

  //* ==========================================================*

  const renderOrderCard = (

    order: Order,

    index: number

  ) => {

    const timer =

      getTimer(order);

    const orderNumber =

      getOrderNumber(order);

    const orderId =

      getOrderId(order);

    const customerName =

      order.customerName ||

      "Customer";

    const fileName =

      order.fileName ||

      "Document";

    const copies =

      order.copies ?? 1;

    const pages =

      order.totalPages ??

      order.pages ??

      1;

    const paperSize =

      order.paperSize ||

      "A4";

    const printType =

      order.printType ||

      (

        order.colorMode ===

          "color"

          ? "Color"

          : "B&W"

      );

    const sides =

      order.sides === "double"

        ? "Double-sided"

        : order.sides === "single"

          ? "Single-sided"

          : order.doubleSided

            ? "Double-sided"

            : "Single-sided";

    const orderKey =

      getOrderKey(

        order,

        index

      );

    const isUpdating =

      updatingOrderId ===

      orderId;

    return (

      <article

        className="order-card"

        key={orderKey}

      >


        <div className="order-top">

          <div>

            <h3>

              Order #{orderNumber}

            </h3>

            <p className="file-name">

              {fileName}

            </p>

          </div>

          <span

            className={

              `status ${order.status}`

            }

          >

            {order.status.toUpperCase()}

          </span>

        </div>


        {timer.type !==

          "none" && (

            <div

              className={

                `deadline ${timer.type ===

                  "grace"

                  ? "grace"

                  : timer.type ===

                    "expired"

                    ? "expired"

                    : ""

                }`

              }

            >

              <span>

                {timer.label}

              </span>

              <strong>

                {timer.time}

              </strong>

            </div>

          )}


        <div className="order-details">

          <div>

            <span>

              Customer

            </span>

            <strong>

              {customerName}

            </strong>

          </div>

          <div>

            <span>

              Copies

            </span>

            <strong>

              {copies}

            </strong>

          </div>

          <div>

            <span>

              Pages

            </span>

            <strong>

              {pages}

            </strong>

          </div>

          <div>

            <span>

              Paper

            </span>

            <strong>

              {paperSize}

            </strong>

          </div>

          <div>

            <span>

              Print

            </span>

            <strong>

              {printType}

            </strong>

          </div>

          <div>

            <span>

              Sides

            </span>

            <strong>

              {sides}

            </strong>

          </div>

        </div>


        <div className="print-instructions">

          <h4>

            Print Instructions

          </h4>

          <p>

            <strong>

              Copies:

            </strong>{" "}

            {copies}

          </p>

          <p>

            <strong>

              Pages:

            </strong>{" "}

            {pages}

          </p>

          <p>

            <strong>

              Paper:

            </strong>{" "}

            {paperSize}

          </p>

          <p>

            <strong>

              Type:

            </strong>{" "}

            {printType}

          </p>

          {order.sides && (

            <p>

              <strong>

                Sides:

              </strong>{" "}

              {sides}

            </p>

          )}

          {order.pagesPerSide && (

            <p>

              <strong>

                Pages per side:

              </strong>{" "}

              {order.pagesPerSide}

            </p>

          )}

          {order.colorPages && (

            <p>

              <strong>

                Color pages:

              </strong>{" "}

              {order.colorPages}

            </p>

          )}

          {order.bwPages && (

            <p>

              <strong>

                B&W pages:

              </strong>{" "}

              {order.bwPages}

            </p>

          )}

        </div>


        <div className="order-details">
          <div>
            <span>Created</span>
            <strong>
              {order.createdAt
                ? new Date(order.createdAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })
                : "--"}
            </strong>
          </div>
        </div>
        <div>
          <button
            type="button"
            onClick={handleUseCurrentLocation}
            disabled={locationLoading}
          >
            {locationLoading
              ? "Getting Location..."
              : "Use Current Shop Location"}
          </button>

          {locationError && (
            <p role="alert">{locationError}</p>
          )}


        </div>



        <div className="document-download">

          <button

            className="download-button"

            type="button"

            disabled={

              downloadingOrderId ===

              orderId

            }

            onClick={() =>

              downloadDocument(

                order

              )

            }

          >

            {downloadingOrderId ===

              orderId

              ? "Downloading..."

              : "Download Document"}

          </button>

        </div>


        <div className="order-action">

          {((order.status === "payment_submitted" && order.paymentStatus === "pending_verification") ||
            (order.status === "awaiting_payment" && (!order.paymentMethod || order.paymentMethod === "upi_direct"))) && (
              <div className="payment-verification">
                <h4>Payment Verification</h4>

                <p>
                  The customer has been asked to pay directly to your shop.
                </p>

                <p>
                  Confirm the transaction in your merchant UPI app or bank
                  account. A screenshot alone is not payment confirmation.
                </p>

                {order.paymentStatus === "pending_verification" && <>
                  <p><strong>Customer UTR:</strong> <code>{order.paymentUtr || "Not provided"}</code></p>
                  {order.paymentSubmittedAt && <p>Submitted: {new Date(order.paymentSubmittedAt).toLocaleString()}</p>}
                </>}

                <button
                  className="action-button accept"
                  type="button"
                  disabled={isUpdating || !orderId || (order.paymentMethod === "upi_direct" && order.paymentStatus === "not_submitted")}
                  onClick={() => orderId && verifyPayment(order)}
                >
                  {isUpdating
                    ? "Verifying..."
                    : "Confirm Payment Received"}
                </button>
                {order.paymentMethod === "upi_direct" && order.paymentStatus === "pending_verification" && (
                  <button className="action-button reject" type="button" disabled={isUpdating || !orderId} onClick={() => void rejectUpiClaim(order)}>
                    Reject UPI claim
                  </button>
                )}
              </div>
            )}


          {order.status === "confirmed" && (
            <p className="payment-confirmed">
              ✓ Payment verified. Order confirmed.
            </p>
          )}
          {order.status === "confirmed" && (
            <button
              onClick={() => updateStatus(order.status, "accepted")}
            >
              Accept Order
            </button>
          )}

          {(
            order.status === "placed" || order.status === "pending") && (
              <div className="quotation-form">
                <h4>Send Quotation</h4>

                {order.estimateStatus === "sent" ? (
                  <p>Quotation sent. Waiting for customer response.</p>
                ) : (
                  <>
                    <label>
                      Quoted price (₹)
                      <input
                        type="number"
                        min="1"
                        step="0.01"
                        value={quotingOrderId === orderId ? quotePrice : ""}
                        onChange={(event) => {
                          setQuotingOrderId(orderId);
                          setQuotePrice(event.target.value);
                        }}
                        placeholder="Enter total price"
                      />
                    </label>

                    <label>
                      Estimated time (minutes)
                      <input
                        type="number"
                        min="1"
                        max="1440"
                        step="1"
                        value={quotingOrderId === orderId ? quoteMinutes : "10"}
                        onChange={(event) => {
                          setQuotingOrderId(orderId);
                          setQuoteMinutes(event.target.value);
                        }}
                      />
                    </label>

                    <label>
                      Note (optional)
                      <textarea
                        maxLength={300}
                        value={quotingOrderId === orderId ? quoteNote : ""}
                        onChange={(event) => {
                          setQuotingOrderId(orderId);
                          setQuoteNote(event.target.value);
                        }}
                        placeholder="Any instructions for the customer"
                      />
                    </label>

                    <button
                      className="action-button accept"
                      type="button"
                      disabled={isUpdating || !orderId}
                      onClick={() => orderId && sendQuotation(orderId)}
                    >
                      {updatingOrderId === orderId
                        ? "Sending..."
                        : "Send Quotation"}
                    </button>
                  </>
                )}
              </div>
            )}



          {order.status ===

            "accepted" && (

              <button

                className="action-button printing"

                type="button"

                disabled={

                  isUpdating

                }

                onClick={() => {

                  if (!orderId) {

                    setMessage(

                      "Order ID is missing."

                    );

                    return;

                  }

                  console.log(

                    "START PRINTING CLICKED:",

                    orderId

                  );

                  updateStatus(

                    orderId,

                    "printing"

                  );
                }}



              >

                {isUpdating

                  ? "Starting..."

                  : "Start Printing"}

              </button>

            )}


          {order.status ===

            "printing" && (

              <button

                className="action-button ready"

                type="button"

                disabled={

                  isUpdating

                }

                onClick={() => {

                  if (!orderId) {

                    setMessage(

                      "Order ID is missing."

                    );

                    return;

                  }

                  console.log(

                    "MARK READY CLICKED:",

                    orderId

                  );

                  updateStatus(

                    orderId,

                    "ready"

                  );

                }}

              >

                {isUpdating

                  ? "Updating..."

                  : "Mark Ready"}

              </button>

            )}


          {order.status ===

            "ready" && (

              <button

                className="action-button collected"

                type="button"

                disabled={

                  isUpdating

                }

                onClick={() => {

                  if (!orderId) {

                    setMessage(

                      "Order ID is missing."

                    );

                    return;

                  }

                  console.log(

                    "MARK COLLECTED CLICKED:",

                    orderId

                  );

                  updateStatus(

                    orderId,

                    "collected"

                  );

                }}

              >

                {isUpdating

                  ? "Updating..."

                  : "Mark Collected"}

              </button>

            )}


          {order.status ===

            "expired" && (

              <span

                className="expired-label"

              >

                Order Expired

              </span>

            )}

        </div>

      </article >

    );

  };

  //* ==========================================================*

  //* ORDER SECTION*

  //* ==========================================================*

  const renderOrderSection = (

    title: string,

    description: string,

    sectionOrders: Order[]

  ) => {

    return (

      <section

        className={

          `order-section ${sectionOrders.length ===

            0

            ? "is-empty"

            : ""

          }`

        }

      >

        <div className="section-title">

          <div>

            <h2>

              {title}

            </h2>

            <p>

              {description}

            </p>

          </div>

          <span className="section-count">

            {sectionOrders.length}

          </span>

        </div>

        {sectionOrders.length ===

          0 ? (

          <div className="empty-section">

            <h3>

              No orders

            </h3>

            <p>

              Nothing here right now.

            </p>

          </div>

        ) : (

          <div className="orders">

            {sectionOrders.map(

              (order, index) =>

                renderOrderCard(

                  order,

                  index

                )

            )}

          </div>

        )}

      </section>


    );

  };

  //* ==========================================================*

  //* SHOP OWNER LOGIN*
  if (!isAuthenticated) {
    return (
      <div className="page login-page">
        <main className="dashboard-content login-container">
          {!isRegistering ? (
            <form className="shop-login-form" onSubmit={handleLogin}>
              <h1>PrintNAI Shop</h1>
              <p>Sign in to manage your shop orders.</p>
              {registrationMessage && <div className="message" role="status">{registrationMessage}</div>}
              <label htmlFor="shop-login-email">Email address</label>
              <input
                id="shop-login-email"
                type="email"
                value={loginEmail}
                onChange={(event) => setLoginEmail(event.target.value)}
                autoComplete="username"
                required
              />
              <label htmlFor="shop-login-password">Password</label>
              <div className="password-field">
                <input
                  id="shop-login-password"
                  type={loginPasswordVisible ? "text" : "password"}
                  value={loginPassword}
                  onChange={(event) => setLoginPassword(event.target.value)}
                  autoComplete="current-password"
                  required
                />
                <PasswordEye
                  visible={loginPasswordVisible}
                  onToggle={() => setLoginPasswordVisible((current) => !current)}
                />
              </div>
              {loginError && <div className="message" role="alert">{loginError}</div>}
              <button type="submit" disabled={loginLoading}>
                {loginLoading ? "Signing in..." : "Sign In"}
              </button>
              <p>New to PrintNAI?</p>
              <button type="button" onClick={() => { setIsRegistering(true); setLoginError(""); setRegistrationMessage(""); }}>
                Register a new shop
              </button>
            </form>
          ) : (
            <form className="shop-login-form" onSubmit={handleShopRegistration}>
              <h1>Register your shop</h1>
              <p>Create a shop-owner account for PrintNAI.</p>
              <label htmlFor="register-owner-name">Owner full name</label>
              <input id="register-owner-name" value={registrationName} onChange={(event) => setRegistrationName(event.target.value)} autoComplete="name" maxLength={100} required />
              <label htmlFor="register-owner-email">Email address</label>
              <input id="register-owner-email" type="email" value={registrationEmail} onChange={(event) => setRegistrationEmail(event.target.value)} autoComplete="email" maxLength={254} required />
              <label htmlFor="register-owner-phone">Phone number</label>
              <input id="register-owner-phone" type="tel" value={registrationPhone} onChange={(event) => setRegistrationPhone(event.target.value)} autoComplete="tel" maxLength={20} required />
              <label htmlFor="register-owner-password">Password (minimum 8 characters)</label>
              <input id="register-owner-password" type="password" value={registrationPassword} onChange={(event) => setRegistrationPassword(event.target.value)} autoComplete="new-password" minLength={8} required />
              <label htmlFor="register-shop-name">Shop name</label>
              <input id="register-shop-name" value={registrationShopName} onChange={(event) => setRegistrationShopName(event.target.value)} maxLength={120} required />
              <label htmlFor="register-shop-address">Shop address</label>
              <textarea id="register-shop-address" value={registrationAddress} onChange={(event) => setRegistrationAddress(event.target.value)} maxLength={500} required />
              {registrationError && <div className="message" role="alert">{registrationError}</div>}
              <button type="submit" disabled={registrationLoading}>
                {registrationLoading ? "Creating account..." : "Create shop account"}
              </button>
              <button type="button" onClick={() => { setIsRegistering(false); setRegistrationError(""); }}>
                Back to sign in
              </button>
            </form>
          )}
        </main>
      </div>
    );
  }

  //* LOADING*

  //* ==========================================================*

  if (

    loading &&

    orders.length === 0

  ) {

    return (

      <div className="loading">

        Loading PrintNAI Shop

        Dashboard...

      </div>

    );

  }

  //* ==========================================================*

  //* MAIN UI*

  //* ==========================================================*

  return (

    <div className="page">


      <header className="header">

        <div>

          <h1>

            PrintNAI Shop

          </h1>

          <p>

            Manage incoming print

            orders and track

            production.

          </p>

        </div>

        <div className="header-actions">
          <button className="refresh" type="button" onClick={loadOrders}>
            Refresh Orders
          </button>
          <button className="refresh" type="button" onClick={handleLogout}>
            Logout
          </button>
          <button
            type="button"
            onClick={toggleSound}
            aria-label={isSoundMuted ? "Unmute order notifications" : "Mute order notifications"}
          >
            {isSoundMuted ? "🔇 Unmute Sound" : "🔔 Mute Sound"}
          </button>
        </div>

      </header>
      <section className="shop-location-section">
        <h2>Shop Location</h2>
        <p>
          Set your shop's GPS coordinates for customer directions
          and nearby-shop discovery.
        </p>

        <button
          type="button"
          onClick={handleUseCurrentLocation}
          disabled={locationLoading}
        >
          {locationLoading ? "Getting Location..." : "Use Current Shop Location"}
        </button>

        {locationError && (
          <p role="alert" className="message">
            {locationError}
          </p>
        )}

        {shopLocation.latitude !== null &&
          shopLocation.longitude !== null && (
            <div>
              <p>
                Latitude: {shopLocation.latitude.toFixed(6)}
              </p>
              <p>
                Longitude: {shopLocation.longitude.toFixed(6)}
              </p>

              <a
                href={`https://www.google.com/maps?q=${shopLocation.latitude},${shopLocation.longitude}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                View location in Google Maps
              </a>
            </div>
          )}
      </section>


      {message && (

        <div className="message">

          {message}

        </div>

      )}


      <div className="dashboard-layout">


        <aside className="sidebar">

          <button

            className={

              `sidebar-button ${activeTab ===

                "orders"

                ? "active"

                : ""

              }`

            }

            type="button"

            onClick={() =>

              setActiveTab(

                "orders"

              )

            }

          >

            <span>

              Orders

            </span>

          </button>

          <button

            className={

              `sidebar-button ${activeTab ===

                "history"

                ? "active"

                : ""

              }`

            }

            type="button"

            onClick={() =>

              setActiveTab(

                "history"

              )

            }

          >

            <span>

              History

            </span>

          </button>
          <button
            className={`sidebar-button ${activeTab === "settings" ? "active" : ""
              }`}
            type="button"
            onClick={() => {
              if (ownerVerified) {
                setActiveTab("settings");
              } else {
                setOwnerVerifyError("");
                setOwnerPassword("");
                setShowOwnerVerifyModal(true);
              }
            }}
          >
            <span>Settings</span>
          </button>

          <div className="sidebar-shop">

            <strong>

              PrintMart

            </strong>

            <span>

              Near VVCE Gate,

              Mysuru

            </span>

            <span className="open">

              ● Shop Open

            </span>

          </div>

        </aside>


        <main className="dashboard-content">


          {activeTab ===

            "orders" && (

              <>


                <div className="stats">

                  <div className="stat-card">

                    <strong>

                      {activeCount}

                    </strong>

                    <span>

                      Active Orders

                    </span>

                  </div>

                  <div className="stat-card">

                    <strong>

                      {newOrders.length}

                    </strong>

                    <span>

                      New Orders

                    </span>

                  </div>

                  <div className="stat-card">

                    <strong>

                      {readyOrders.length}

                    </strong>

                    <span>

                      Ready

                    </span>

                  </div>

                  <div className="stat-card expired-stat">

                    <strong>

                      {expiredOrders.length}

                    </strong>

                    <span>

                      Expired

                    </span>

                  </div>

                </div>


                <div className="order-sections">

                  {renderOrderSection(

                    "New Orders",

                    "Orders waiting for acceptance",

                    newOrders

                  )}

                  {renderOrderSection(

                    "Accepted / Preparing",

                    "Currently being processed",

                    preparingOrders

                  )}

                  {renderOrderSection(

                    "Ready to Collect",

                    "Waiting for customer",

                    readyOrders

                  )}

                  {renderOrderSection(

                    "Expired",

                    "Exceeded 15 minutes",

                    expiredOrders

                  )}

                </div>

              </>

            )}


          {activeTab ===

            "history" && (

              <>

                <div className="history-header">

                  <div>

                    <h2>

                      Order History

                    </h2>

                    <p>

                      Collected orders

                      from your shop.

                    </p>

                  </div>

                  <div className="history-filter">

                    <label

                      htmlFor="history-date"

                    >

                      Date

                    </label>

                    <input

                      id="history-date"

                      type="date"

                      value={

                        historyDate

                      }

                      onChange={(event) =>

                        setHistoryDate(

                          event.target

                            .value

                        )

                      }
                    />

                    {historyDate && (

                      <button

                        className="clear-filter"

                        type="button"

                        onClick={() =>

                          setHistoryDate(

                            ""

                          )

                        }

                      >

                        Clear

                      </button>


                    )}

                  </div>

                </div>


                {filteredHistory.length ===

                  0 ? (

                  <div className="empty-section">

                    <h3>

                      No collected

                      orders

                    </h3>

                    <p>

                      There are no

                      collected orders

                      for the selected

                      date.

                    </p>

                  </div>


                ) : (

                  <div className="orders">

                    {filteredHistory.map(

                      (

                        order,

                        index

                      ) =>

                        renderOrderCard(

                          order,

                          index

                        )

                    )}

                  </div>

                )}

              </>

            )}

          {activeTab === "settings" && ownerVerified && (
            <section className="settings-panel">
              <h2>Shop Settings</h2>
              <p>Manage your shop profile, location, and customer payment details.</p>

              {settingsLoading && <p role="status">Loading shop profile…</p>}
              {settingsError && <div className="message" role="alert">{settingsError}</div>}
              {settingsMessage && <div className="message" role="status">{settingsMessage}</div>}

              <div className="settings-card">
                <h3>Shop Profile</h3>
                <form onSubmit={handleSavePaymentSettings}>
                  <label htmlFor="settings-shop-name">Shop name</label>
                  <input id="settings-shop-name" value={shopName} onChange={(e) => setShopName(e.target.value)} maxLength={120} required />
                  <label htmlFor="settings-shop-address">Shop address</label>
                  <textarea id="settings-shop-address" value={shopAddress} onChange={(e) => setShopAddress(e.target.value)} maxLength={500} required />
                  <label htmlFor="settings-upi-id">UPI ID / payment handle</label>
                  <input id="settings-upi-id" value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="shopname@upi" maxLength={100} />
                  <button type="submit" disabled={settingsSaving || settingsLoading}>
                    {settingsSaving ? "Saving…" : "Save Profile & UPI ID"}
                  </button>
                </form>
              </div>

              <div className="settings-card">
                <h3>Shop Location</h3>
                <p>Save your shop's GPS coordinates for customer directions and nearby-shop discovery.</p>
                <button type="button" onClick={handleUseCurrentLocation} disabled={locationLoading}>
                  {locationLoading ? "Getting Location…" : "Use Current Shop Location"}
                </button>
                {locationError && <p role="alert" className="message">{locationError}</p>}
                {shopLocation.latitude !== null && shopLocation.longitude !== null && (
                  <p>Saved coordinates: {shopLocation.latitude.toFixed(6)}, {shopLocation.longitude.toFixed(6)}</p>
                )}
              </div>

              <div className="settings-card">
                <h3>Payment QR Code</h3>
                <p>Upload the merchant QR customers should scan to pay your shop directly.</p>
                {(qrPreview || paymentQrUrl) && (
                  <img src={qrPreview || (paymentQrUrl.startsWith("http") ? paymentQrUrl : `${API_BASE}${paymentQrUrl}`)} alt="Shop payment QR code preview" style={{ width: 220, maxWidth: "100%", objectFit: "contain", border: "1px solid #e2e8f0", borderRadius: 12, padding: 8 }} />
                )}
                <label htmlFor="settings-qr-file">Choose QR image (PNG, JPG, WebP; max 5 MB)</label>
                <input id="settings-qr-file" type="file" accept="image/png,image/jpeg,image/webp" onChange={handleQrFileChange} />
                <button type="button" onClick={handleUploadQr} disabled={!qrFile || qrUploading}>
                  {qrUploading ? "Uploading…" : "Upload QR Code"}
                </button>
              </div>
            </section>
          )}

        </main>

      </div>

      {showOwnerVerifyModal && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-labelledby="owner-verify-title">
          <div className="modal">
            <h2 id="owner-verify-title">Verify Shop Owner</h2>
            <p>Enter your account password to access Settings.</p>

            <form
              onSubmit={(event) => {
                event.preventDefault();
                void verifyShopOwner();
              }}
            >
              <label htmlFor="owner-verification-password">Account password</label>
              <input
                id="owner-verification-password"
                type="password"
                value={ownerPassword}
                onChange={(event) => setOwnerPassword(event.target.value)}
                placeholder="Enter owner password"
                autoComplete="current-password"
                required
              />

              {ownerVerifyError && (
                <p className="error-message" role="alert">{ownerVerifyError}</p>
              )}

              <div className="modal-actions">
                <button
                  type="button"
                  onClick={() => {
                    setShowOwnerVerifyModal(false);
                    setOwnerPassword("");
                    setOwnerVerifyError("");
                  }}
                  disabled={ownerVerifying}
                >
                  Cancel
                </button>

                <button type="submit" disabled={ownerVerifying || !ownerPassword.trim()}>
                  {ownerVerifying ? "Verifying..." : "Verify"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>

  );

}
const unlockNotificationAudio = async () => {
  try {
    const audioContext = new AudioContext();

    if (audioContext.state === "suspended") {
      await audioContext.resume();
    }

    await audioContext.close();
  } catch (error) {
    console.warn("Could not unlock notification audio.", error);
  }
};
function announceNewOrder(
  orderNumber?: string,
  isMuted: boolean = false
) {
  // Respect the mute setting for both sound and speech
  if (isMuted) {
    return;
  }

  // Play the notification sound
  void playNewOrderSound();

  // Announce the new order
  if ("speechSynthesis" in window) {
    const message = orderNumber
      ? `New PrintNAI order ${orderNumber}. Please review and accept the order.`
      : "New PrintNAI order received. Please review and accept the order.";

    // Prevent old announcements from queuing up
    window.speechSynthesis.cancel();

    const speech = new SpeechSynthesisUtterance(message);
    speech.lang = "en-IN";
    speech.rate = 1;
    speech.volume = 1;

    window.speechSynthesis.speak(speech);
  }
}


const playNewOrderSound = async () => {
  let audioContext: AudioContext | undefined;

  try {
    audioContext = new AudioContext();

    if (audioContext.state === "suspended") {
      await audioContext.resume();
    }

    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();

    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(
      880,
      audioContext.currentTime
    );

    gain.gain.setValueAtTime(0.15, audioContext.currentTime);
    gain.gain.setValueAtTime(
      0,
      audioContext.currentTime + 0.3
    );

    oscillator.connect(gain);
    gain.connect(audioContext.destination);

    oscillator.start();
    oscillator.stop(audioContext.currentTime + 0.3);

    oscillator.onended = () => {
      void audioContext?.close();
    };
  } catch (error) {
    console.warn("Could not play new-order notification sound.", error);
    if (audioContext && audioContext.state !== "closed") {
      await audioContext.close();
    }
  }
};


export default App;
