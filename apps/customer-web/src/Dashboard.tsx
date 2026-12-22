
import { useCallback, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import { API_BASE_URL, apiRequest, createCustomerOrder } from "./api";
import type { Socket } from "socket.io-client";
import { manageSocketReconnection } from "./socketReconnect";
import AccountSettings from "./components/AccountSettings";
import {
    beginSynchronization,
    bindCustomerOrderSocket,
    joinCustomerOrderRooms,
    captureRevision,
    consumeFollowUp,
    consumeSynchronizationFollowUp,
    finishSynchronization,
    isRevisionCurrent,
    markSocketRevision as markSocketRevisionHelper,
    mergeOrderUpdate,
    mergeOrdersWithUpdate,
    normalizeOrders,
    reconcileOrders,
    reconcileSelectedOrder,
} from "./orderSynchronization";

type Order = {
    id: string;
    orderNumber: string;
    shopId: string;
    fileName: string;
    totalPages: number;
    copies: number;
    paperSize: string;
    sides: string;
    colorMode: string;
    pageSelection?: string;
    customPages?: string;
    colorPages?: string;
    bwPages?: string;
    pagesPerSide?: number;
    status: string;
    price: number;
    finalPrice?: number;
    estimatedTimeMinutes?: number | null;
    estimateStatus?: "pending" | "sent";
    estimateNote?: string;
    paymentQrUrl?: string;
    payment_qr_url?: string;

    paymentUpiId?: string;
    payment_upi_id?: string;

    paymentStatus?:
    | "not_submitted"
    | "pending_verification"
    | "verified"
    | "rejected";

    paymentUtr?: string;
    payment_utr?: string;
    paymentMethod?: "upi_direct" | "razorpay";
    paymentRejectionReason?: string;
    documentAvailable?: boolean;

};


type Shop = {
    id?: string;
    _id?: string;
    name: string;
    address?: string;
    latitude?: number;
    longitude?: number;
    distanceKm?: number;
    distance_km?: number;
    wait_minutes?: number;
    waitMinutes?: number;
    is_open?: boolean;
    isOpen?: boolean;
};

function calculateDistanceKm(
    customerLat: number,
    customerLon: number,
    shopLat: number,
    shopLon: number
): number {


    const earthRadiusKm = 6371;
    const toRadians = (degrees: number) =>
        (degrees * Math.PI) / 180;

    const latDifference = toRadians(shopLat - customerLat);
    const lonDifference = toRadians(shopLon - customerLon);

    const a =
        Math.sin(latDifference / 2) ** 2 +
        Math.cos(toRadians(customerLat)) *
        Math.cos(toRadians(shopLat)) *
        Math.sin(lonDifference / 2) ** 2;

    const safeA = Math.min(1, Math.max(0, a));

    return (
        2 *
        earthRadiusKm *
        Math.atan2(
            Math.sqrt(safeA),
            Math.sqrt(1 - safeA)
        )
    );
}


type DashboardProps = {
    onLogout: () => void;
};

const orderSteps = [
    "Order Placed",
    "Quotation Accepted",
    "Payment",
    "Printing",
    "Ready",
    "Collected",
];

function getOrderProgress(status: string): number {
    switch (status) {
        case "placed":
        case "pending":
            return 1;

        case "accepted":
            return 2;

        case "awaiting_payment":
        case "payment_submitted":
        case "confirmed":
            return 3;

        case "printing":
            return 4;

        case "ready":
            return 5;

        case "collected":
            return 6;

        default:
            return 0;
    }
}
function isValidPageRange(
    value: string,
    totalPages: number
): boolean {
    const trimmed = value.trim();

    if (!trimmed) return false;

    const parts = trimmed
        .split(",")
        .map((p) => p.trim());

    for (const part of parts) {
        if (!part) return false;

        const rangeMatch = part.match(/^(\d+)\s*-\s*(\d+)$/);
        const singleMatch = part.match(/^(\d+)$/);

        if (rangeMatch) {
            const start = Number(rangeMatch[1]);
            const end = Number(rangeMatch[2]);

            if (
                start < 1 ||
                end < 1 ||
                start > totalPages ||
                end > totalPages ||
                start > end
            ) {
                return false;
            }
        } else if (singleMatch) {
            const page = Number(singleMatch[1]);

            if (page < 1 || page > totalPages) {
                return false;
            }
        } else {
            return false;
        }
    }

    return true;
}

function Dashboard({ onLogout }: DashboardProps) {
    const socketRef = useRef<Socket | null>(null);
    const joinedOrderIdsRef = useRef(new Set<string>());
    const orderSubmissionRef = useRef<{
        fingerprint: string;
        key: string;
    } | null>(null);
    const orderCreationInFlightRef = useRef(false);
    const syncInFlightRef = useRef({ inFlight: false });
    const mountedRef = useRef(true);
    const socketRevisionRef = useRef({
        revision: 0,
        followUpQueued: false,
        followUpUsed: false,
    });
    const [reviewOrder, setReviewOrder] = useState<Order | null>(null);
    const [policyAccepted, setPolicyAccepted] = useState(false);
    const [socketConnected, setSocketConnected] = useState(false);
    const [orders, setOrders] = useState<Order[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [showHistory, setShowHistory] = useState(false);
    const [showAccountSettings, setShowAccountSettings] = useState(false);
    const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
    const [respondingOrderId, setRespondingOrderId] =
        useState<string | null>(null);
    const [creatingOrder, setCreatingOrder] = useState(false);
    const [upiDetailsByOrder, setUpiDetailsByOrder] = useState<Record<string, { shopName: string; upiId: string; qrUrl: string; amount: number }>>({});
    const [upiUtr, setUpiUtr] = useState("");

    const [quotationMessage, setQuotationMessage] = useState("");


    const [uploading, setUploading] = useState(false);
    const [uploadMessage, setUploadMessage] = useState("");

    const [uploadedFile, setUploadedFile] = useState<{
        id: string;
        fileName: string;
        totalPages: number;
    } | null>(null);

    const [shops, setShops] = useState<Shop[]>([]);
    const [selectedShop, setSelectedShop] = useState("");

    const [copies, setCopies] = useState(1);
    const [paperSize, setPaperSize] = useState("A4");
    const [sides, setSides] = useState("single");
    const [pagesPerSide, setPagesPerSide] = useState(1);

    const [pageSelection, setPageSelection] = useState("all");
    const [customPages, setCustomPages] = useState("");
    const [colorPages, setColorPages] = useState("");
    const [bwPages, setBwPages] = useState("");

    const [customPagesError, setCustomPagesError] = useState("");
    const [colorPagesError, setColorPagesError] = useState("");
    const [bwPagesError, setBwPagesError] = useState("");
    const [customerLocation, setCustomerLocation] = useState<{
        latitude: number;
        longitude: number;
    } | null>(null);


    const [locationMessage, setLocationMessage] = useState("");
    const [locationLoading, setLocationLoading] = useState(false);

    // Recalculate distances whenever shops or customer GPS changes.

    const getShopDistanceKm = (shop: Shop): number | null => {
        if (
            customerLocation &&
            typeof shop.latitude === "number" &&
            typeof shop.longitude === "number" &&
            Number.isFinite(shop.latitude) &&
            Number.isFinite(shop.longitude)
        ) {
            return calculateDistanceKm(
                customerLocation.latitude,
                customerLocation.longitude,
                shop.latitude,
                shop.longitude
            );
        }

        const savedDistance = shop.distanceKm ?? shop.distance_km;

        return typeof savedDistance === "number" &&
            Number.isFinite(savedDistance) &&
            savedDistance >= 0
            ? savedDistance
            : null;
    };

    const sortedShops = [...shops].sort((a, b) => {
        const distanceA = getShopDistanceKm(a) ?? Infinity;
        const distanceB = getShopDistanceKm(b) ?? Infinity;

        return distanceA - distanceB;
    });

    /* ============================================================
       LOAD ORDERS
    ============================================================ */


    const loadOrders = useCallback(async (showLoading = true) => {
        if (!beginSynchronization(syncInFlightRef.current)) {
            return;
        }

        const requestRevision = captureRevision(socketRevisionRef.current);
        if (showLoading) {
            setLoading(true);
        }

        try {
            const token = localStorage.getItem("printnai_token");

            if (!token) {
                throw new Error("Authentication required");
            }

            const data = await apiRequest("/orders", {
                headers: {
                    Authorization: `Bearer ${token}`,
                },
            });

            if (!mountedRef.current) {
                return;
            }

            const normalizedOrders = normalizeOrders(data.orders || []) as Order[];
            if (!isRevisionCurrent(
                socketRevisionRef.current,
                requestRevision
            )) {
                return;
            }

            setOrders((currentOrders) =>
                isRevisionCurrent(socketRevisionRef.current, requestRevision)
                    ? reconcileOrders(currentOrders, normalizedOrders) as Order[]
                    : currentOrders
            );
            setSelectedOrder((currentOrder) =>
                isRevisionCurrent(socketRevisionRef.current, requestRevision)
                    ? reconcileSelectedOrder(currentOrder, normalizedOrders) as Order | null
                    : currentOrder
            );
            setError("");
        } catch (err) {
            if (mountedRef.current) {
                setError(
                    err instanceof Error
                        ? err.message
                        : "Failed to load orders"
                );
            }
        } finally {
            finishSynchronization(syncInFlightRef.current);
            if (mountedRef.current && showLoading) {
                setLoading(false);
            }
            const revisionFollowUp = consumeFollowUp(socketRevisionRef.current);
            const queuedRefresh = consumeSynchronizationFollowUp(
                syncInFlightRef.current
            );
            const followUpRequired = revisionFollowUp || queuedRefresh;
            if (mountedRef.current && followUpRequired) {
                void loadOrders(false);
            }
        }
    }, []);

    useEffect(() => {
        console.log("DEBUG: Initial orders effect running");
        mountedRef.current = true;
        void loadOrders();
    }, [loadOrders]);



    async function respondToQuotation(
        order: Order,
        decision: "accept" | "reject"
    ) {
        try {
            setQuotationMessage("");

            const token = localStorage.getItem("printnai_token");

            if (!token) {
                throw new Error("Please log in again.");
            }

            setRespondingOrderId(order.id);

            const data = await apiRequest(
                `/orders/${encodeURIComponent(order.id)}/quote-response`,
                {
                    method: "PATCH",
                    headers: {
                        Authorization: `Bearer ${token}`,
                        "Content-Type": "application/json",
                    },
                    body: JSON.stringify({ decision }),
                }
            );

            if (data.success === false) {
                throw new Error(
                    data.message || "Failed to respond to quotation."
                );
            }

            setQuotationMessage(
                decision === "accept"
                    ? "Quotation accepted successfully."
                    : "Quotation rejected successfully."
            );

            await loadOrders();

            setSelectedOrder((current) =>
                current && current.id === order.id
                    ? {
                        ...current,
                        status:
                            decision === "accept" ? "awaiting_payment" : "rejected",
                    }
                    : current
            );
        } catch (err) {
            setQuotationMessage(
                err instanceof Error
                    ? err.message
                    : "Failed to respond to quotation."
            );
        } finally {
            setRespondingOrderId(null);
        }
    }

    async function payWithRazorpay(order: Order) {
        try {
            setQuotationMessage("");

            const token = localStorage.getItem("printnai_token");

            if (!token) {
                throw new Error("Please log in again.");
            }

            setRespondingOrderId(order.id);

            // Step 1: Create Razorpay order through PrintNAI backend.
            const paymentData = await apiRequest(
                `/orders/${encodeURIComponent(order.id)}/create-payment`,
                {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${token}`,
                        "Content-Type": "application/json",
                    },
                }
            );

            if (!paymentData.success) {
                throw new Error(
                    paymentData.message || "Unable to start payment."
                );
            }

            if (!window.Razorpay) {
                throw new Error("Razorpay Checkout has not loaded. Please refresh.");
            }

            // Step 2: Open Razorpay Checkout.
            const razorpay = new window.Razorpay({
                key: paymentData.keyId,
                amount: paymentData.amount,
                currency: paymentData.currency,
                name: "PrintNAI",
                description: `Print Order ${paymentData.orderNumber}`,
                order_id: paymentData.razorpayOrderId,

                // Step 3: Send payment response to backend verification API.
                handler: async (response) => {
                    try {
                        const verificationData = await apiRequest(
                            `/orders/${encodeURIComponent(order.id)}/verify-payment`,
                            {
                                method: "POST",
                                headers: {
                                    Authorization: `Bearer ${token}`,
                                    "Content-Type": "application/json",
                                },
                                body: JSON.stringify(response),
                            }
                        );

                        if (!verificationData.success) {
                            throw new Error(
                                verificationData.message ||
                                "Payment verification failed."
                            );
                        }

                        setQuotationMessage(
                            "Payment verified! Your order is confirmed."
                        );

                        await loadOrders();

                        setSelectedOrder((current) =>
                            current && current.id === order.id
                                ? {
                                    ...current,
                                    status: "confirmed",
                                    paymentStatus: "verified",
                                }
                                : current
                        );

                    } catch (error) {
                        setQuotationMessage(
                            error instanceof Error
                                ? error.message
                                : "Payment verification failed."
                        );
                    } finally {
                        setRespondingOrderId(null);
                    }
                },

                theme: {
                    color: "#2563eb",
                },

                modal: {
                    ondismiss: () => {
                        setRespondingOrderId(null);
                        setQuotationMessage("Payment window closed.");
                    },
                },
            });

            razorpay.open();

        } catch (error) {
            setQuotationMessage(
                error instanceof Error
                    ? error.message
                    : "Unable to start payment."
            );

            setRespondingOrderId(null);
        }
    }

    async function loadUpiDetails(order: Order) {
        if (respondingOrderId === order.id) return;
        setRespondingOrderId(order.id);
        setQuotationMessage("");
        try {
            const data = await apiRequest(`/orders/${encodeURIComponent(order.id)}/select-payment-method`, {
                method: "POST",
                body: JSON.stringify({ paymentMethod: "upi_direct" }),
            });
            if (!data.success) throw new Error(data.message || "Unable to load shop UPI details.");
            setUpiDetailsByOrder((current) => ({ ...current, [order.id]: data.payment }));
            setSelectedOrder((current) => current?.id === order.id ? { ...current, paymentMethod: "upi_direct" } : current);
            setUpiUtr(order.paymentUtr ?? "");
        } catch (error) {
            setQuotationMessage(error instanceof Error ? error.message : "Unable to load shop UPI details.");
        } finally {
            setRespondingOrderId(null);
        }
    }

    async function submitUpiClaim(order: Order) {
        if (respondingOrderId === order.id) return;
        setRespondingOrderId(order.id);
        setQuotationMessage("");
        try {
            const data = await apiRequest(`/orders/${encodeURIComponent(order.id)}/payment-proof`, {
                method: "POST",
                body: JSON.stringify({ utr: upiUtr }),
            });
            if (!data.success) throw new Error(data.message || "Unable to submit payment reference.");
            setQuotationMessage("UPI claim submitted. The shop must verify receipt before the order is confirmed.");
            await loadOrders();
        } catch (error) {
            setQuotationMessage(error instanceof Error ? error.message : "Unable to submit payment reference.");
        } finally {
            setRespondingOrderId(null);
        }
    }

    /* ============================================================
       SOCKET.IO
    ============================================================ */


    useEffect(() => {
        const token = localStorage.getItem("printnai_token");

        if (!token) return;
        mountedRef.current = true;

        const socket = io(API_BASE_URL, {
            auth: (callback) => callback({ token: localStorage.getItem("printnai_token") ?? "" }),
            withCredentials: false,
            reconnection: false,
        });

        socketRef.current = socket;

        const markSocketRevision = () => {
            markSocketRevisionHelper(
                socketRevisionRef.current,
                syncInFlightRef.current.inFlight
            );
        };

        const handleConnect = () => {
            if (!mountedRef.current) return;
            joinedOrderIdsRef.current.clear();
            console.log("PrintNAI live connection established:", socket.id);
            setSocketConnected(true);
            void loadOrders(false);
        };

        const handleConnectError = (err: Error) => {
            if (!mountedRef.current) return;
            console.error("Socket connection error:", err.message);
            setSocketConnected(false);
        };

        const handleDisconnect = () => {
            if (!mountedRef.current) return;
            joinedOrderIdsRef.current.clear();
            setSocketConnected(false);
        };

        const handleStatusUpdate = (update: {
            orderId: string;
            status: string;
            orderNumber?: string;
            finalPrice?: number;
            final_price?: number;
            estimatedTimeMinutes?: number | null;
            estimated_time_minutes?: number | null;
            estimateStatus?: "pending" | "sent";
            estimate_status?: "pending" | "sent";
            estimateNote?: string;
            estimate_note?: string;
            paymentStatus?:
            | "not_submitted"
            | "pending_verification"
            | "verified"
            | "rejected";
            paymentRejectionReason?: string;
        }) => {
            if (!mountedRef.current) return;
            markSocketRevision();
            setOrders((currentOrders) =>
                mergeOrdersWithUpdate(currentOrders, update) as Order[]
            );

            setSelectedOrder((currentOrder) => {
                if (
                    !currentOrder ||
                    String(currentOrder.id) !== String(update.orderId)
                ) {
                    return currentOrder;
                }

                return mergeOrderUpdate(currentOrder, update);
            });
        };

        const handleQuoteUpdate = (update: {
            orderId: string;
            status?: string;
            orderNumber?: string;
            finalPrice?: number;
            final_price?: number;
            estimatedTimeMinutes?: number | null;
            estimated_time_minutes?: number | null;
            estimateStatus?: "pending" | "sent";
            estimate_status?: "pending" | "sent";
            estimateNote?: string;
            estimate_note?: string;
        }) => {
            if (!mountedRef.current) return;
            markSocketRevision();
            setOrders((currentOrders) =>
                mergeOrdersWithUpdate(currentOrders, update) as Order[]
            );

            setSelectedOrder((currentOrder) => {
                if (
                    !currentOrder ||
                    String(currentOrder.id) !== String(update.orderId)
                ) {
                    return currentOrder;
                }

                return mergeOrderUpdate(currentOrder, update);
            });
            if (!syncInFlightRef.current.inFlight) {
                void loadOrders(false);
            }
        };

        const cleanupSocket = bindCustomerOrderSocket(socket, {
            connect: handleConnect,
            connectError: handleConnectError,
            disconnect: handleDisconnect,
            statusUpdate: handleStatusUpdate,
            quoteUpdate: handleQuoteUpdate,
        });
        const stopSocketReconnection = manageSocketReconnection(
            socket,
            () => localStorage.getItem("printnai_token") ?? "",
            { onAuthenticationRejected: onLogout }
        );

        return () => {
            mountedRef.current = false;
            cleanupSocket();
            stopSocketReconnection();
            socketRef.current = null;
        };
    }, [loadOrders, onLogout]);
    useEffect(() => {
        if (!socketConnected || !socketRef.current) {
            return;
        }

        joinCustomerOrderRooms(
            socketRef.current,
            orders.map((order) => String(order.id)),
            joinedOrderIdsRef.current
        );
    }, [orders, socketConnected]);

    useEffect(() => {
        const interval = window.setInterval(() => {
            void loadOrders(false);
        }, 15000);

        return () => {
            window.clearInterval(interval);
        };
    }, [loadOrders]);
    /* ============================================================
       LOAD SHOPS
    ============================================================ */



    useEffect(() => {
        async function loadShops() {
            try {
                const data = await apiRequest("/shops");
                setShops(data.shops || []);
            } catch (err) {
                console.error("Failed to load shops:", err);
            }
        }

        loadShops();
    }, []);



    /* ============================================================
       UPLOAD PDF
    ============================================================ */

    async function handleFileUpload(
        event: React.ChangeEvent<HTMLInputElement>
    ) {
        const input = event.target;
        const file = input.files?.[0];

        if (!file) return;

        if (file.type !== "application/pdf") {
            setUploadMessage(
                "Only PDF files are allowed."
            );
            return;
        }

        try {
            setUploading(true);
            setUploadMessage("");

            const token =
                localStorage.getItem("printnai_token");

            if (!token) {
                throw new Error(
                    "Authentication required"
                );
            }

            const formData = new FormData();

            formData.append("file", file);

            const response = await fetch(
                `${API_BASE_URL}/api/files`,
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
                throw new Error(
                    data.message || "Upload failed"
                );
            }

            setUploadedFile({
                id: data.file.id,
                fileName: data.file.fileName,
                totalPages: data.file.totalPages,
            });

            setUploadMessage(
                `Uploaded successfully — ${data.file.totalPages} pages`
            );
        } catch (err) {
            setUploadMessage(
                err instanceof Error
                    ? err.message
                    : "Upload failed"
            );
        } finally {
            setUploading(false);
            input.value = "";
        }
    }

    /* ============================================================
       VALIDATION
    ============================================================ */

    function handleCustomPagesChange(
        value: string
    ) {
        setCustomPages(value);

        if (!uploadedFile) return;

        if (
            value.trim() &&
            !isValidPageRange(
                value,
                uploadedFile.totalPages
            )
        ) {
            setCustomPagesError(
                `Enter valid pages between 1 and ${uploadedFile.totalPages}.`
            );
        } else {
            setCustomPagesError("");
        }
    }

    function handleColorPagesChange(
        value: string
    ) {
        setColorPages(value);

        if (!uploadedFile) return;

        if (
            value.trim() &&
            !isValidPageRange(
                value,
                uploadedFile.totalPages
            )
        ) {
            setColorPagesError(
                `Enter valid pages between 1 and ${uploadedFile.totalPages}.`
            );
        } else {
            setColorPagesError("");
        }
    }

    function handleBwPagesChange(
        value: string
    ) {
        setBwPages(value);

        if (!uploadedFile) return;

        if (
            value.trim() &&
            !isValidPageRange(
                value,
                uploadedFile.totalPages
            )
        ) {
            setBwPagesError(
                `Enter valid pages between 1 and ${uploadedFile.totalPages}.`
            );
        } else {
            setBwPagesError("");
        }
    }

    /* ============================================================
       CREATE ORDER
    ============================================================ */

    async function handleCreateOrder() {
        if (orderCreationInFlightRef.current) return;

        if (!uploadedFile) {
            alert("Please upload a document first.");
            return;
        }

        if (!selectedShop) {
            alert("Please select a print shop.");
            return;
        }

        if (pageSelection === "custom") {
            if (!customPages.trim()) {
                alert(
                    "Please enter the pages you want to print."
                );
                return;
            }

            if (
                !isValidPageRange(
                    customPages,
                    uploadedFile.totalPages
                )
            ) {
                alert(
                    `Pages must be between 1 and ${uploadedFile.totalPages}.`
                );
                return;
            }
        }

        if (
            colorPages.trim() &&
            !isValidPageRange(
                colorPages,
                uploadedFile.totalPages
            )
        ) {
            alert("Invalid color pages.");
            return;
        }

        if (
            bwPages.trim() &&
            !isValidPageRange(
                bwPages,
                uploadedFile.totalPages
            )
        ) {
            alert("Invalid black & white pages.");
            return;
        }

        const compactPageRanges = (value: string) =>
            value.trim().replace(/\s+/g, "");
        const orderRequest = {
            shopId: String(selectedShop).toLowerCase(),
            fileId: String(uploadedFile.id).toLowerCase(),
            copies: Number(copies),
            paperSize,
            sides,
            pageSelection,
            customPages:
                pageSelection === "custom"
                    ? compactPageRanges(customPages)
                    : undefined,
            colorPages: colorPages.trim()
                ? compactPageRanges(colorPages)
                : undefined,
            bwPages: bwPages.trim()
                ? compactPageRanges(bwPages)
                : undefined,
            pagesPerSide: Number(pagesPerSide),
        };
        const fingerprint = JSON.stringify(orderRequest);
        let submission = orderSubmissionRef.current;
        if (!submission || submission.fingerprint !== fingerprint) {
            submission = {
                fingerprint,
                key: `${Date.now().toString(36)}.${globalThis.crypto.randomUUID()}`,
            };
            orderSubmissionRef.current = submission;
        }

        orderCreationInFlightRef.current = true;
        setCreatingOrder(true);

        try {
            const data = await createCustomerOrder(
                orderRequest,
                submission.key
            );
            if (!data.success) {
                throw new Error(data.message || "Failed to create order");
            }

            // Clear the key only after the server confirms success; failed or
            // ambiguous requests retain it for a safe resubmission.
            orderSubmissionRef.current = null;

            alert(
                `Order placed successfully!\nOrder: ${data.order?.orderNumber ||
                "Created"
                }`
            );

            await loadOrders();

            setUploadedFile(null);
            setSelectedShop("");
            setCustomPages("");
            setColorPages("");
            setBwPages("");

            setCustomPagesError("");
            setColorPagesError("");
            setBwPagesError("");

            setCopies(1);
            setPaperSize("A4");
            setSides("single");
            setPagesPerSide(1);
            setPageSelection("all");
        } catch (err) {
            alert(
                err instanceof Error
                    ? err.message
                    : "Failed to create order"
            );
        } finally {
            orderCreationInFlightRef.current = false;
            setCreatingOrder(false);
        }
    }

    /* ============================================================
       STATUS
    ============================================================ */

    function formatStatus(status: string) {
        switch (status) {
            case "placed":
            case "pending":
                return "Order Placed";

            case "accepted":
                return "Accepted";
            case "awaiting_payment":
                return "Payment Required";

            case "confirmed":
                return "Payment Received — Order Confirmed";

            case "printing":
                return "Printing";

            case "ready":
                return "Ready for Collection";

            case "collected":
                return "Collected";

            case "cancelled":
                return "Cancelled";

            case "rejected":
                return "Rejected";

            case "failed":
                return "Failed";

            case "expired":
                return "Expired";

            default:
                return status;
        }
    }

    function getStatusColor(status: string) {
        switch (status) {
            case "collected":
                return "#16A34A";

            case "ready":
                return "#2563EB";

            case "printing":
                return "#F59E0B";

            case "accepted":
                return "#7C3AED";

            case "rejected":
            case "cancelled":
            case "failed":
            case "expired":
                return "#DC2626";

            default:
                return "#64748B";
        }
    }

    function getCustomerLocation() {
        if (!navigator.geolocation) {
            setLocationMessage("Your browser does not support location access.");
            return;
        }

        setLocationLoading(true);
        setLocationMessage("Getting your location...");


        navigator.geolocation.getCurrentPosition(
            (position) => {
                const location = {
                    latitude: position.coords.latitude,
                    longitude: position.coords.longitude,
                };

                setCustomerLocation(location);
                setLocationMessage("Location detected successfully.");
                setLocationLoading(false);
            },
            (error) => {
                setLocationLoading(false);

                switch (error.code) {
                    case error.PERMISSION_DENIED:
                        setLocationMessage("Please allow location access to find nearby shops.");
                        break;
                    case error.POSITION_UNAVAILABLE:
                        setLocationMessage("Your location is currently unavailable.");
                        break;
                    case error.TIMEOUT:
                        setLocationMessage("Location request timed out. Please try again.");
                        break;
                    default:
                        setLocationMessage("Unable to get your location.");
                }
            },
            {
                enableHighAccuracy: true,
                timeout: 15000,
                maximumAge: 60000,
            }
        );
    }



    /* ============================================================
       RENDER
    ============================================================ */

    return (
        <div className="app-shell">
            <div className="app-container">

                {/* ==================================================
                    HEADER
                ================================================== */}

                <header className="app-header" style={{ position: "sticky", top: 12, zIndex: 20 }}>
                    <a href="#top" className="brand" style={{ textDecoration: "none" }}>
                        <div className="brand-icon">🖨️</div>
                        <div>
                            <h1 className="brand-name">PrintNAI</h1>
                            <p className="brand-tagline">Smart printing, made simple</p>
                        </div>
                    </a>
                    <nav aria-label="Main navigation" style={{ display: "flex", alignItems: "center", gap: 18, flexWrap: "wrap" }}>
                        <button type="button" className="btn-secondary" onClick={() => { setShowHistory(false); document.getElementById("orders")?.scrollIntoView({ behavior: "smooth" }); }}>Orders</button>
                        <a href="#how-it-works" style={{ color: "var(--text-secondary)", fontSize: ".9rem", fontWeight: 600, textDecoration: "none" }}>Help</a>
                        <button
                            type="button"
                            className="btn-secondary"
                            aria-expanded={showAccountSettings}
                            aria-controls="account-security-panel"
                            onClick={() => setShowAccountSettings((current) => !current)}
                        >
                            Account &amp; Security
                        </button>
                        <div className={`live-status ${socketConnected ? "connected" : ""}`} title={socketConnected ? "Connected to live updates" : "Connecting to live updates"}>
                            <span className="live-dot" />{socketConnected ? "Live" : "Connecting"}
                        </div>
                        <button type="button" className="btn-secondary" onClick={onLogout}>👤 Logout</button>
                    </nav>
                </header>

                {showAccountSettings && (
                    <section
                        id="account-security-panel"
                        className="settings-card"
                        aria-label="Account and security settings"
                    >
                        <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => setShowAccountSettings(false)}
                        >
                            Close account settings
                        </button>
                        <AccountSettings />
                    </section>
                )}

                <section id="top" className="hero" style={{ marginTop: 24 }}>
                    <p style={{ margin: "0 0 8px", color: "var(--brand-primary)", fontSize: ".82rem", fontWeight: 800, textTransform: "uppercase", letterSpacing: ".08em" }}>Campus printing, simplified</p>
                    <h2 className="hero-title">Good {new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}, Tejas 👋</h2>
                    <p className="hero-subtitle">Get your documents printed without the waiting.</p>
                </section>

                {/* ==================================================
                    HERO / UPLOAD
                ================================================== */}

                <section className="section">
                    <div className="upload-card order-hub">

                        <div className="upload-icon">
                            📄
                        </div>

                        <h2 className="upload-title">
                            Upload your PDF
                        </h2>

                        <p className="upload-description">
                            Choose a PDF to get started, customize your print settings, and select a nearby shop.
                        </p>

                        <label
                            className="btn-primary"
                            style={{
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                gap: 8,
                                cursor: uploading
                                    ? "not-allowed"
                                    : "pointer",
                                opacity: uploading
                                    ? 0.7
                                    : 1,
                            }}
                        >
                            {uploading
                                ? "Uploading..."
                                : "📤 Upload PDF"}

                            <input
                                type="file"
                                accept="application/pdf"
                                onChange={
                                    handleFileUpload
                                }
                                disabled={uploading}
                                style={{
                                    display: "none",
                                }}
                            />
                        </label>

                        <p
                            style={{
                                marginTop: 14,
                                marginBottom: 0,
                                fontSize: "0.8rem",
                                color:
                                    "var(--text-muted)",
                            }}
                        >
                            PDF files only
                        </p>
                        <div
                            id="how-it-works"
                            className="order-steps"
                            aria-label="How ordering works"
                        >
                            <div className="order-step">
                                <span className="order-step-icon">📤</span>
                                <span>Upload</span>
                            </div>

                            <div className="order-step">
                                <span className="order-step-icon">⚙️</span>
                                <span>Set</span>
                            </div>

                            <div className="order-step">
                                <span className="order-step-icon">💳</span>
                                <span>Pay</span>
                            </div>

                            <div className="order-step">
                                <span className="order-step-icon">🎉</span>
                                <span>Collect</span>
                            </div>
                        </div>
                    </div>
                </section>




                <div className="location-card">
                    <button
                        type="button"
                        onClick={getCustomerLocation}
                        disabled={locationLoading}
                    >
                        {locationLoading ? "Detecting location..." : "Use my location"}
                    </button>

                    {locationMessage && <p>{locationMessage}</p>}

                    {customerLocation && (
                        <p>
                            Latitude: {customerLocation.latitude.toFixed(6)},
                            Longitude: {customerLocation.longitude.toFixed(6)}
                        </p>
                    )}
                </div>


                {/* UPLOAD MESSAGE */}

                {uploadMessage && (
                    <div
                        style={{
                            padding: "12px 16px",
                            marginBottom: 16,
                            borderRadius: 10,
                            background:
                                uploadMessage.startsWith(
                                    "Uploaded successfully"
                                )
                                    ? "#ecfdf5"
                                    : "#fef2f2",
                            color:
                                uploadMessage.startsWith(
                                    "Uploaded successfully"
                                )
                                    ? "#047857"
                                    : "#dc2626",
                            border:
                                "1px solid " +
                                (uploadMessage.startsWith(
                                    "Uploaded successfully"
                                )
                                    ? "#a7f3d0"
                                    : "#fecaca"),
                        }}
                    >
                        {uploadMessage}
                    </div>
                )}

                {/* ==================================================
                    SELECTED DOCUMENT
                ================================================== */}

                {uploadedFile && (
                    <section className="section">
                        <div className="card">

                            <div
                                style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent:
                                        "space-between",
                                    gap: 16,
                                    flexWrap: "wrap",
                                }}
                            >
                                <div
                                    style={{
                                        display: "flex",
                                        alignItems:
                                            "center",
                                        gap: 14,
                                        minWidth: 0,
                                    }}
                                >
                                    <div
                                        style={{
                                            width: 48,
                                            height: 48,
                                            display: "grid",
                                            placeItems:
                                                "center",
                                            flexShrink: 0,
                                            background:
                                                "#fee2e2",
                                            borderRadius: 12,
                                            fontSize: 24,
                                        }}
                                    >
                                        📄
                                    </div>

                                    <div
                                        style={{
                                            minWidth: 0,
                                        }}
                                    >
                                        <p
                                            style={{
                                                margin: 0,
                                                fontSize:
                                                    "0.78rem",
                                                color:
                                                    "var(--text-muted)",
                                                fontWeight: 600,
                                                textTransform:
                                                    "uppercase",
                                            }}
                                        >
                                            Selected document
                                        </p>

                                        <h3
                                            style={{
                                                margin:
                                                    "3px 0 0",
                                                fontSize:
                                                    "1rem",
                                                overflow:
                                                    "hidden",
                                                textOverflow:
                                                    "ellipsis",
                                                whiteSpace:
                                                    "nowrap",
                                            }}
                                            title={
                                                uploadedFile.fileName
                                            }
                                        >
                                            {
                                                uploadedFile.fileName
                                            }
                                        </h3>
                                    </div>
                                </div>

                                <div
                                    style={{
                                        padding:
                                            "8px 12px",
                                        background:
                                            "var(--brand-light)",
                                        color:
                                            "var(--brand-active)",
                                        borderRadius: 999,
                                        fontSize:
                                            "0.85rem",
                                        fontWeight: 700,
                                    }}
                                >
                                    ✓{" "}
                                    {
                                        uploadedFile.totalPages
                                    }{" "}
                                    pages
                                </div>
                            </div>

                            <div
                                style={{
                                    marginTop: 18,
                                    paddingTop: 16,
                                    borderTop:
                                        "1px solid var(--border-light)",
                                    color:
                                        "var(--text-secondary)",
                                    fontSize:
                                        "0.9rem",
                                }}
                            >
                                ✓ Your document is ready.
                                Now choose a print shop.
                            </div>
                        </div>
                    </section>
                )}

                {/* ==================================================
                    SHOP SELECTION
                ================================================== */}



                {uploadedFile &&
                    shops.length > 0 && (
                        <section className="section">
                            <div className="card">

                                <div className="section-header">
                                    <div>
                                        <h2 className="section-title">
                                            Choose a print shop
                                        </h2>

                                        <p className="section-subtitle">
                                            Select the shop where
                                            you want to collect
                                            your printed document.
                                            {customerLocation
                                                ? " Shops with GPS coordinates are sorted nearest first."
                                                : " Use your location to sort shops by distance."}
                                        </p>
                                    </div>

                                    <div
                                        style={{
                                            padding:
                                                "6px 10px",
                                            borderRadius: 999,
                                            background:
                                                "var(--brand-light)",
                                            color:
                                                "var(--brand-active)",
                                            fontSize:
                                                "0.78rem",
                                            fontWeight: 700,
                                        }}
                                    >
                                        {sortedShops.length} shops
                                    </div>
                                </div>

                                <div className="form-group">
                                    <label className="form-label">
                                        Print shop
                                    </label>

                                    <select
                                        className="select-field"
                                        value={selectedShop}
                                        onChange={(e) =>
                                            setSelectedShop(
                                                e.target.value
                                            )
                                        }
                                    >
                                        <option value="">
                                            Select a print shop
                                        </option>

                                        {sortedShops
                                            .filter(
                                                (shop) =>
                                                    Boolean(
                                                        shop.id ||
                                                        shop._id
                                                    )
                                            )
                                            .map((shop) => {
                                                const id =
                                                    String(
                                                        shop.id ||
                                                        shop._id
                                                    );

                                                return (

                                                    <option key={id} value={id}>
                                                        {shop.name}
                                                        {getShopDistanceKm(shop) !== null
                                                            ? ` — ${getShopDistanceKm(shop)!.toFixed(2)} km away`
                                                            : " — Distance unavailable"}
                                                    </option>

                                                );
                                            })}
                                    </select>
                                </div>

                                {selectedShop &&
                                    (() => {
                                        const shop =
                                            sortedShops.find(
                                                (item) =>
                                                    String(
                                                        item.id ||
                                                        item._id
                                                    ) ===
                                                    selectedShop
                                            );

                                        if (!shop)
                                            return null;

                                        return (
                                            <div
                                                style={{
                                                    marginTop: 20,
                                                    padding: 20,
                                                    background:
                                                        "#f8fafc",
                                                    border:
                                                        "1px solid var(--border-light)",
                                                    borderRadius:
                                                        14,
                                                }}
                                            >
                                                <div
                                                    style={{
                                                        display:
                                                            "flex",
                                                        justifyContent:
                                                            "space-between",
                                                        gap: 16,
                                                        flexWrap:
                                                            "wrap",
                                                    }}
                                                >
                                                    <div>
                                                        <h3
                                                            style={{
                                                                margin: 0,
                                                            }}
                                                        >
                                                            🏪{" "}
                                                            {
                                                                shop.name
                                                            }
                                                        </h3>

                                                        {shop.address && (
                                                            <p
                                                                style={{
                                                                    margin:
                                                                        "5px 0 0",
                                                                    color:
                                                                        "var(--text-secondary)",
                                                                }}
                                                            >
                                                                📍{" "}
                                                                {
                                                                    shop.address
                                                                }
                                                            </p>
                                                        )}
                                                    </div>

                                                    {(shop.isOpen ?? shop.is_open) !==
                                                        undefined && (
                                                            <span
                                                                style={{
                                                                    padding:
                                                                        "6px 10px",
                                                                    borderRadius:
                                                                        999,
                                                                    background:
                                                                        (shop.isOpen ?? shop.is_open)
                                                                            ? "#dcfce7"
                                                                            : "#fee2e2",
                                                                    color:
                                                                        (shop.isOpen ?? shop.is_open)
                                                                            ? "#166534"
                                                                            : "#991b1b",
                                                                    fontWeight: 700,
                                                                    fontSize:
                                                                        "0.78rem",
                                                                }}
                                                            >
                                                                ●{" "}
                                                                {(shop.isOpen ?? shop.is_open)
                                                                    ? "Open now"
                                                                    : "Closed"}
                                                            </span>
                                                        )}
                                                </div>

                                                <div
                                                    style={{
                                                        display:
                                                            "grid",
                                                        gridTemplateColumns:
                                                            "repeat(2,1fr)",
                                                        gap: 12,
                                                        marginTop: 18,
                                                    }}
                                                >
                                                    {(shop.distanceKm != null || shop.distance_km !== undefined) && (
                                                        <div className="order-summary-item">
                                                            <span className="order-summary-label">
                                                                Distance
                                                            </span>

                                                            <span className="order-summary-value">
                                                                📍{" "}
                                                                {
                                                                    typeof shop.distanceKm === "number"
                                                                        ? shop.distanceKm.toFixed(2)
                                                                        : shop.distance_km
                                                                }{" "}
                                                                km
                                                            </span>
                                                        </div>
                                                    )}{shop.latitude != null && shop.longitude != null && (
                                                        <a
                                                            href={`https://www.google.com/maps/dir/?api=1&destination=${shop.latitude},${shop.longitude}`}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                        >
                                                            Get Directions
                                                        </a>
                                                    )}
                                                    {(shop.waitMinutes ?? shop.wait_minutes) !==
                                                        undefined && (
                                                            <div className="order-summary-item">
                                                                <span className="order-summary-label">
                                                                    Estimated wait
                                                                </span>

                                                                <span className="order-summary-value">
                                                                    ⏱️{" "}
                                                                    {
                                                                        shop.waitMinutes ?? shop.wait_minutes
                                                                    }{" "}
                                                                    min
                                                                </span>
                                                            </div>
                                                        )}
                                                </div>
                                            </div>
                                        );
                                    })()}
                            </div>
                        </section>
                    )}

                {/* ==================================================
                    PRINTING OPTIONS
                ================================================== */}

                {uploadedFile &&
                    selectedShop && (
                        <section className="section">
                            <div className="settings-card">

                                <div className="section-header">
                                    <div>
                                        <h2 className="section-title">
                                            Printing options
                                        </h2>

                                        <p className="section-subtitle">
                                            Customize how your
                                            document should be
                                            printed.
                                        </p>
                                    </div>
                                </div>

                                {/* PAGES */}

                                <div
                                    style={{
                                        marginTop: 24,
                                        padding: 18,
                                        background:
                                            "#f8fafc",
                                        border:
                                            "1px solid var(--border-light)",
                                        borderRadius: 14,
                                    }}
                                >
                                    <h3
                                        style={{
                                            margin:
                                                "0 0 16px",
                                        }}
                                    >
                                        📄 Pages
                                    </h3>

                                    <div className="form-group">
                                        <label className="form-label">
                                            Pages to print
                                        </label>

                                        <select
                                            className="select-field"
                                            value={
                                                pageSelection
                                            }
                                            onChange={(e) =>
                                                setPageSelection(
                                                    e.target
                                                        .value
                                                )
                                            }
                                        >
                                            <option value="all">
                                                All Pages
                                            </option>

                                            <option value="custom">
                                                Select Specific Pages
                                            </option>
                                        </select>
                                    </div>

                                    {pageSelection ===
                                        "custom" && (
                                            <div
                                                className="form-group"
                                                style={{
                                                    marginTop: 16,
                                                }}
                                            >
                                                <label className="form-label">
                                                    Specific pages
                                                </label>

                                                <input
                                                    className="input-field"
                                                    value={
                                                        customPages
                                                    }
                                                    onChange={(e) =>
                                                        handleCustomPagesChange(
                                                            e.target
                                                                .value
                                                        )
                                                    }
                                                    placeholder="Example: 1-5, 8, 10-15"
                                                />

                                                <p
                                                    style={{
                                                        fontSize:
                                                            "0.78rem",
                                                        color:
                                                            customPagesError
                                                                ? "#dc2626"
                                                                : "var(--text-muted)",
                                                    }}
                                                >
                                                    {customPagesError ||
                                                        `Pages 1-${uploadedFile.totalPages}`}
                                                </p>
                                            </div>
                                        )}
                                </div>

                                {/* BASIC SETTINGS */}

                                <div
                                    style={{
                                        marginTop: 18,
                                        display: "grid",
                                        gridTemplateColumns:
                                            "repeat(2,1fr)",
                                        gap: 18,
                                    }}
                                >
                                    <div className="form-group">
                                        <label className="form-label">
                                            Number of copies
                                        </label>

                                        <input
                                            className="input-field"
                                            type="number"
                                            min="1"
                                            value={copies}
                                            onChange={(e) =>
                                                setCopies(
                                                    Math.max(
                                                        1,
                                                        Number(
                                                            e
                                                                .target
                                                                .value
                                                        )
                                                    )
                                                )
                                            }
                                        />
                                    </div>

                                    <div className="form-group">
                                        <label className="form-label">
                                            Paper size
                                        </label>

                                        <select
                                            className="select-field"
                                            value={paperSize}
                                            onChange={(e) =>
                                                setPaperSize(
                                                    e.target
                                                        .value
                                                )
                                            }
                                        >
                                            <option value="A4">
                                                A4
                                            </option>

                                            <option value="A3">
                                                A3
                                            </option>

                                            <option value="Letter">
                                                Letter
                                            </option>
                                        </select>
                                    </div>

                                    <div className="form-group">
                                        <label className="form-label">
                                            Print sides
                                        </label>

                                        <select
                                            className="select-field"
                                            value={sides}
                                            onChange={(e) =>
                                                setSides(
                                                    e.target
                                                        .value
                                                )
                                            }
                                        >
                                            <option value="single">
                                                Single Side
                                            </option>

                                            <option value="double">
                                                Double Side
                                            </option>
                                        </select>
                                    </div>

                                    <div className="form-group">
                                        <label className="form-label">
                                            Pages per side
                                        </label>

                                        <select
                                            className="select-field"
                                            value={
                                                pagesPerSide
                                            }
                                            onChange={(e) =>
                                                setPagesPerSide(
                                                    Number(
                                                        e.target
                                                            .value
                                                    )
                                                )
                                            }
                                        >
                                            {[1, 2, 4, 6, 9, 16].map(
                                                (n) => (
                                                    <option
                                                        key={n}
                                                        value={n}
                                                    >
                                                        {n} Page
                                                        {n >
                                                            1
                                                            ? "s"
                                                            : ""}{" "}
                                                        per Side
                                                    </option>
                                                )
                                            )}
                                        </select>
                                    </div>
                                </div>

                                {/* COLOR */}

                                <div
                                    style={{
                                        marginTop: 24,
                                        padding: 18,
                                        background:
                                            "#f8fafc",
                                        border:
                                            "1px solid var(--border-light)",
                                        borderRadius: 14,
                                    }}
                                >
                                    <h3
                                        style={{
                                            margin:
                                                "0 0 16px",
                                        }}
                                    >
                                        🎨 Color settings
                                    </h3>

                                    <div
                                        style={{
                                            display:
                                                "grid",
                                            gridTemplateColumns:
                                                "repeat(2,1fr)",
                                            gap: 18,
                                        }}
                                    >
                                        <div className="form-group">
                                            <label className="form-label">
                                                Color pages
                                            </label>

                                            <input
                                                className="input-field"
                                                value={
                                                    colorPages
                                                }
                                                onChange={(e) =>
                                                    handleColorPagesChange(
                                                        e
                                                            .target
                                                            .value
                                                    )
                                                }
                                                placeholder="Example: 1, 5, 8-10"
                                            />

                                            {colorPagesError && (
                                                <p
                                                    style={{
                                                        color:
                                                            "#dc2626",
                                                        fontSize:
                                                            "0.78rem",
                                                    }}
                                                >
                                                    {
                                                        colorPagesError
                                                    }
                                                </p>
                                            )}
                                        </div>

                                        <div className="form-group">
                                            <label className="form-label">
                                                Black & White pages
                                            </label>

                                            <input
                                                className="input-field"
                                                value={
                                                    bwPages
                                                }
                                                onChange={(e) =>
                                                    handleBwPagesChange(
                                                        e
                                                            .target
                                                            .value
                                                    )
                                                }
                                                placeholder="Example: 2-4, 6"
                                            />

                                            {bwPagesError && (
                                                <p
                                                    style={{
                                                        color:
                                                            "#dc2626",
                                                        fontSize:
                                                            "0.78rem",
                                                    }}
                                                >
                                                    {
                                                        bwPagesError
                                                    }
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                </div>
                                {/* SUMMARY */}

                                <div className="summary-card">
                                    <h3>
                                        🧾 Print summary
                                    </h3>

                                    <div
                                        style={{
                                            display:
                                                "grid",
                                            gridTemplateColumns:
                                                "repeat(2,1fr)",
                                            gap: 10,
                                            marginTop: 16,
                                        }}
                                    >
                                        <div className="order-summary-item">
                                            <span className="order-summary-label">
                                                Document
                                            </span>

                                            <span className="order-summary-value">
                                                {
                                                    uploadedFile.fileName
                                                }
                                            </span>
                                        </div>

                                        <div className="order-summary-item">
                                            <span className="order-summary-label">
                                                Pages
                                            </span>

                                            <span className="order-summary-value">
                                                {pageSelection ===
                                                    "all"
                                                    ? `All ${uploadedFile.totalPages}`
                                                    : customPages}
                                            </span>
                                        </div>

                                        <div className="order-summary-item">
                                            <span className="order-summary-label">
                                                Copies
                                            </span>

                                            <span className="order-summary-value">
                                                {copies}
                                            </span>
                                        </div>

                                        <div className="order-summary-item">
                                            <span className="order-summary-label">
                                                Paper
                                            </span>

                                            <span className="order-summary-value">
                                                {paperSize}
                                            </span>
                                        </div>

                                        <div className="order-summary-item">
                                            <span className="order-summary-label">
                                                Sides
                                            </span>

                                            <span className="order-summary-value">
                                                {sides ===
                                                    "double"
                                                    ? "Double"
                                                    : "Single"}
                                            </span>
                                        </div>

                                        <div className="order-summary-item">
                                            <span className="order-summary-label">
                                                Pages / side
                                            </span>

                                            <span className="order-summary-value">
                                                {
                                                    pagesPerSide
                                                }
                                            </span>
                                        </div>
                                    </div>

                                    <div className="summary-total">
                                        <strong>
                                            Ready to print?
                                        </strong>

                                        <span className="summary-price">
                                            Ready
                                        </span>
                                    </div>
                                </div>

                                <button
                                    type="button"
                                    className="btn-primary"
                                    onClick={
                                        handleCreateOrder
                                    }
                                    disabled={Boolean(
                                        creatingOrder ||
                                        customPagesError ||
                                        colorPagesError ||
                                        bwPagesError
                                    )}
                                    style={{
                                        width: "100%",
                                        marginTop: 20,
                                        minHeight: 52,
                                        fontSize: "1rem",
                                    }}
                                >
                                    {creatingOrder
                                        ? "Placing order..."
                                        : "🖨️ Place Print Order"}
                                </button>
                            </div>
                        </section>
                    )}

                {/* ACTIVE ORDERS / HISTORY */}
                <section id="orders" className="section">
                    <div className="section-header" style={{ alignItems: "center" }}>
                        <div>
                            <h2 className="section-title">{showHistory ? "Order History" : "Your Active Orders"}</h2>
                            <p className="section-subtitle">{showHistory ? "Review your completed and closed orders." : "Track your printing orders in real time."}</p>
                        </div>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                            <button type="button" className={!showHistory ? "btn-primary" : "btn-secondary"} onClick={() => setShowHistory(false)}>Active orders</button>
                            <button type="button" className={showHistory ? "btn-primary" : "btn-secondary"} onClick={() => setShowHistory(true)}>Order history</button>
                        </div>
                    </div>

                    {loading && <div className="empty-state"><div className="empty-state-icon">⏳</div><h3 className="empty-state-title">Loading your orders...</h3></div>}
                    {error && !loading && <div role="alert" style={{ padding: 16, background: "#fef2f2", border: "1px solid #fecaca", borderRadius: 12, color: "#b91c1c" }}>⚠️ {error} <button className="btn-secondary" style={{ marginLeft: 12 }} onClick={() => void loadOrders()}>Try again</button></div>}

                    {!loading && !error && (() => {
                        const closedStatuses = ["collected", "cancelled", "rejected", "failed", "expired"];
                        const visibleOrders = orders.filter((order) => showHistory ? closedStatuses.includes(order.status) : !closedStatuses.includes(order.status));
                        if (visibleOrders.length === 0) {
                            return <div className="empty-state"><div className="empty-state-icon">{showHistory ? "🗂️" : "🖨️"}</div><h3 className="empty-state-title">{showHistory ? "No order history yet" : "No active orders"}</h3><p className="empty-state-text">{showHistory ? "Completed orders will appear here." : "Upload a PDF and place your first print order. You can track its progress here."}</p></div>;
                        }
                        return <div className="orders-grid">
                            {visibleOrders.map((order) => {
                                const progress = getOrderProgress(order.status);
                                const color = getStatusColor(order.status);
                                return <article className="order-card" key={order.id}>
                                    <div className="order-header">
                                        <div style={{ minWidth: 0 }}>
                                            <h3 className="order-number">{order.orderNumber}</h3>
                                            <p className="order-file" title={order.fileName}>📄 {order.fileName}</p>
                                        </div>
                                        <span className="status-badge" style={{ color, background: `${color}15` }}>{formatStatus(order.status)}</span>
                                    </div>
                                    <div className="order-summary" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
                                        <div className="order-summary-item"><span className="order-summary-label">Pages</span><span className="order-summary-value">{order.totalPages}</span></div>
                                        <div className="order-summary-item"><span className="order-summary-label">Copies</span><span className="order-summary-value">{order.copies}</span></div>
                                        <div className="order-summary-item"><span className="order-summary-label">Paper</span><span className="order-summary-value">{order.paperSize}</span></div>
                                    </div>
                                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginTop: 14 }}>
                                        <span style={{ color: "var(--text-secondary)", fontSize: ".85rem" }}>{order.sides === "double" ? "Double-sided" : "Single-sided"} · {order.colorMode === "color" ? "Colour" : "B&W"}</span>
                                    </div>
                                    {progress > 0 && <div className="progress-card"><div className="progress-track">{orderSteps.map((step, index) => { const done = index + 1 <= progress; return <div className={`progress-step ${done ? "completed" : ""}`} key={step}><div className="progress-dot">{done ? "✓" : index + 1}</div><div className="progress-label">{step}</div></div>; })}</div></div>}
                                    {order.status === "ready" && <p style={{ margin: "12px 0 0", padding: 10, borderRadius: 9, background: "#eff6ff", color: "#1d4ed8", fontSize: ".85rem" }}>📣 Your print is ready for collection.</p>}
                                    {order.status === "collected" && <p style={{ margin: "12px 0 0", padding: 10, borderRadius: 9, background: "#ecfdf5", color: "#047857", fontSize: ".85rem" }}>✓ Order completed. The document is no longer available.</p>}
                                    <button type="button" className="btn-secondary" style={{ width: "100%", marginTop: 14 }} onClick={() => setSelectedOrder(order)}>View Order</button>
                                </article>;
                            })}
                        </div>;
                    })()}
                </section>

                {selectedOrder && <div role="dialog" aria-modal="true" aria-label="Order details" onClick={() => setSelectedOrder(null)} style={{ position: "fixed", inset: 0, zIndex: 100, background: "rgba(15, 23, 42, .5)", display: "grid", placeItems: "center", padding: 16 }}>
                    <div className="card" onClick={(event) => event.stopPropagation()} style={{ width: "min(560px, 100%)", maxHeight: "85vh", overflowY: "auto", boxShadow: "var(--shadow-lg)" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}><div><p style={{ margin: 0, color: "var(--text-muted)", fontSize: ".8rem" }}>ORDER DETAILS</p><h2 style={{ margin: "4px 0 0", fontSize: "1.25rem" }}>{selectedOrder.orderNumber}</h2></div><button type="button" className="btn-secondary" onClick={() => setSelectedOrder(null)}>Close ✕</button></div>
                        <p style={{ overflowWrap: "anywhere", color: "var(--text-secondary)" }}>📄 {selectedOrder.fileName}</p>
                        <div className="order-summary" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
                            <div className="order-summary-item"><span className="order-summary-label">Status</span><span className="order-summary-value">{formatStatus(selectedOrder.status)}</span></div>
                            <div className="order-summary-item"><span className="order-summary-label">Pages</span><span className="order-summary-value">{selectedOrder.pageSelection === "all" ? `All ${selectedOrder.totalPages}` : selectedOrder.customPages || selectedOrder.totalPages}</span></div>
                            <div className="order-summary-item"><span className="order-summary-label">Copies</span><span className="order-summary-value">{selectedOrder.copies}</span></div>
                            <div className="order-summary-item"><span className="order-summary-label">Paper</span><span className="order-summary-value">{selectedOrder.paperSize}</span></div>
                            <div className="order-summary-item"><span className="order-summary-label">Sides</span><span className="order-summary-value">{selectedOrder.sides === "double" ? "Double-sided" : "Single-sided"}</span></div>
                            <div className="order-summary-item"><span className="order-summary-label">Colour pages</span><span className="order-summary-value">{selectedOrder.colorPages || "None"}</span></div>
                            <div className="order-summary-item"><span className="order-summary-label">B&W pages</span><span className="order-summary-value">{selectedOrder.bwPages || "None"}</span></div>
                        </div>

                        {selectedOrder.estimateStatus === "sent" && (
                            <div
                                style={{
                                    marginTop: 18,
                                    padding: 16,
                                    border: "1px solid var(--border-light)",
                                    borderRadius: 12,
                                    background: "#f0fdfa",
                                }}
                            >
                                <h3 style={{ margin: "0 0 12px" }}>
                                    Shop Quotation
                                </h3>
                                <p>
                                    <strong>Quoted price: </strong>
                                    {selectedOrder.finalPrice != null
                                        ? `₹${selectedOrder.finalPrice}`
                                        : "Waiting for shop quotation"}
                                </p>
                                <p>
                                    <strong>Estimated printing time: </strong>
                                    {selectedOrder.estimatedTimeMinutes != null
                                        ? `${selectedOrder.estimatedTimeMinutes} minutes`
                                        : "Not specified"}
                                </p>
                                {selectedOrder.estimateNote && (
                                    <p>
                                        <strong>Shop note: </strong>
                                        {selectedOrder.estimateNote}
                                    </p>
                                )}

                                {selectedOrder.status === "placed" && (
                                    <>
                                        <p>
                                            Please review the quotation before confirming
                                            your order.
                                        </p>

                                        <div
                                            style={{
                                                display: "flex",
                                                gap: 10,
                                                flexWrap: "wrap",
                                            }}
                                        >
                                            <button
                                                type="button"
                                                className="btn-primary"
                                                disabled={respondingOrderId === selectedOrder.id}
                                                onClick={() =>
                                                    respondToQuotation(selectedOrder, "accept")
                                                }
                                            >
                                                {respondingOrderId === selectedOrder.id
                                                    ? "Please wait..."
                                                    : "Accept Quotation"}
                                            </button>

                                            <button
                                                type="button"
                                                className="btn-secondary"
                                                disabled={respondingOrderId === selectedOrder.id}
                                                onClick={() =>
                                                    respondToQuotation(selectedOrder, "reject")
                                                }
                                            >
                                                Reject Quotation
                                            </button>
                                        </div>
                                    </>
                                )}

                                {selectedOrder.status === "awaiting_payment" && (
                                    <div style={{ marginTop: "16px", textAlign: "center" }}>
                                        <h3>Complete Your Payment</h3>
                                        <p>Choose one payment method for this order. The selected method is locked when started.</p>
                                        {selectedOrder.paymentMethod === "razorpay" ? (
                                            <button onClick={() => setReviewOrder(selectedOrder)} disabled={respondingOrderId === selectedOrder.id}>Continue with Razorpay</button>
                                        ) : selectedOrder.paymentMethod === "upi_direct" ? (
                                            <>
                                                {!upiDetailsByOrder[selectedOrder.id] ? (
                                                    <button onClick={() => void loadUpiDetails(selectedOrder)} disabled={respondingOrderId === selectedOrder.id}>Show shop UPI details</button>
                                                ) : (
                                                    <section aria-label="Direct UPI payment details" style={{ margin: "12px auto", maxWidth: 480, padding: 16, border: "1px solid #ddd", borderRadius: 10, textAlign: "left" }}>
                                                        <h4>Pay the shop directly by UPI</h4>
                                                        <p><strong>Shop:</strong> {upiDetailsByOrder[selectedOrder.id].shopName}</p>
                                                        <p><strong>Order:</strong> {selectedOrder.orderNumber}</p>
                                                        <p><strong>Amount:</strong> ₹{upiDetailsByOrder[selectedOrder.id].amount}</p>
                                                        {upiDetailsByOrder[selectedOrder.id].upiId && <p><strong>UPI ID:</strong> <code>{upiDetailsByOrder[selectedOrder.id].upiId}</code></p>}
                                                        {upiDetailsByOrder[selectedOrder.id].qrUrl && <img src={upiDetailsByOrder[selectedOrder.id].qrUrl.startsWith("http") ? upiDetailsByOrder[selectedOrder.id].qrUrl : `${API_BASE_URL}${upiDetailsByOrder[selectedOrder.id].qrUrl}`} alt={`UPI payment QR for ${upiDetailsByOrder[selectedOrder.id].shopName}`} style={{ width: 220, maxWidth: "100%" }} />}
                                                        <p>Transfer directly to this shop. A UTR is a payment claim, not confirmation. The shop must verify receipt.</p>
                                                        {selectedOrder.paymentStatus === "pending_verification" ? <p role="status">UPI claim submitted. Waiting for shop verification.</p> : (
                                                            <>
                                                                {selectedOrder.paymentStatus === "rejected" && <p role="alert">Claim rejected: {selectedOrder.paymentRejectionReason || "Please check your transfer details and submit a new reference."}</p>}
                                                                <label htmlFor="upi-utr">UPI transaction reference (UTR)</label>
                                                                <input id="upi-utr" autoComplete="off" maxLength={30} value={upiUtr} onChange={(event) => setUpiUtr(event.target.value)} aria-describedby="upi-utr-help" />
                                                                <small id="upi-utr-help">Enter the 8–30 character reference from your UPI app. Do not enter a PIN or password.</small>
                                                                <button type="button" onClick={() => void submitUpiClaim(selectedOrder)} disabled={respondingOrderId === selectedOrder.id || !/^[A-Za-z0-9]{8,30}$/.test(upiUtr.trim())}>
                                                                    {respondingOrderId === selectedOrder.id ? "Submitting..." : selectedOrder.paymentStatus === "rejected" ? "Submit new UPI claim" : "I paid — submit UTR"}
                                                                </button>
                                                            </>
                                                        )}
                                                    </section>
                                                )}
                                            </>
                                        ) : (
                                            <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                                                <button onClick={() => setReviewOrder(selectedOrder)} disabled={respondingOrderId === selectedOrder.id}>Pay with Razorpay</button>
                                                <button onClick={() => void loadUpiDetails(selectedOrder)} disabled={respondingOrderId === selectedOrder.id}>{respondingOrderId === selectedOrder.id ? "Loading..." : "Pay shop directly by UPI"}</button>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {selectedOrder.status === "payment_submitted" && (
                                    <p>
                                        Payment submitted. Waiting for shop verification.
                                    </p>

                                )}


                                {selectedOrder.status === "confirmed" && (
                                    <h3>✓ Your order is confirmed!</h3>
                                )}

                                {selectedOrder.status === "rejected" && (
                                    <p>Quotation rejected.</p>
                                )}

                                {quotationMessage && (
                                    <p role="status" aria-live="polite">
                                        {quotationMessage}
                                    </p>
                                )}
                            </div>
                        )}
                        {selectedOrder.documentAvailable === false && <p style={{ marginBottom: 0, color: "var(--text-muted)", fontSize: ".85rem" }}>The uploaded document is no longer available for download.</p>}

                        {
                            reviewOrder && (
                                <div className="modal-overlay">
                                    <div className="modal-content">
                                        <h2>Review Your Order</h2>

                                        <p><strong>Order Number:</strong> {reviewOrder.orderNumber}</p>
                                        <p><strong>Document:</strong> {reviewOrder.fileName}</p>
                                        <p><strong>Total Pages:</strong> {reviewOrder.totalPages}</p>
                                        <p><strong>Copies:</strong> {reviewOrder.copies}</p>
                                        <p><strong>Paper Size:</strong> {reviewOrder.paperSize}</p>
                                        <p><strong>Printing:</strong> {reviewOrder.sides}</p>
                                        <p><strong>Colour Mode:</strong> {reviewOrder.colorMode}</p>

                                        {reviewOrder.pageSelection && (
                                            <p>
                                                <strong>Page Selection:</strong>{" "}
                                                {reviewOrder.pageSelection}
                                            </p>
                                        )}

                                        <h3>
                                            Total Amount: ₹
                                            {reviewOrder.finalPrice ?? reviewOrder.price}
                                        </h3>

                                        <div className="payment-warning">
                                            <h3>Important: Cancellation & Refund Policy</h3>
                                            <p>
                                                Please check your order details carefully before making
                                                payment. Once payment is successful, cancellation due to
                                                a change of mind or incorrect order details may not be
                                                eligible for a refund.
                                            </p>
                                            <p>
                                                Refunds for duplicate payments, failed transactions,
                                                or orders that cannot be fulfilled will be handled
                                                according to the applicable refund policy and law.
                                            </p>
                                        </div>

                                        <label>
                                            <input
                                                type="checkbox"
                                                checked={policyAccepted}
                                                onChange={(e) => setPolicyAccepted(e.target.checked)}
                                            />
                                            I have checked my order details and agree to the payment
                                            and cancellation policy.
                                        </label>

                                        <div className="modal-actions">
                                            <button onClick={() => setReviewOrder(null)}>
                                                Go Back
                                            </button>

                                            <button
                                                disabled={!policyAccepted}
                                                onClick={() => {
                                                    if (!reviewOrder || !policyAccepted) return;

                                                    const order = reviewOrder;
                                                    setReviewOrder(null);
                                                    setPolicyAccepted(false);

                                                    void payWithRazorpay(order);
                                                }}
                                            >
                                                Proceed to Pay
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            )
                        }

                    </div>
                </div>}

            </div>
        </div>
    );
}

export default Dashboard;
