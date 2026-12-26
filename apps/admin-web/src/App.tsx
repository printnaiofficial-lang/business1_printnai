import { useCallback, useEffect, useState } from "react";
import "./App.css";
import Login from "./Login";
import ShopApprovals from "./ShopApprovals";
import ShopsManagement from "./ShopsManagement";
import CustomersManagement from "./CustomersManagement";
import OrdersManagement from "./OrdersManagement";
import Analytics from "./Analytics";
import ActivityLogs from "./ActivityLogs";
import Settings from "./Settings";
import { AdminApiError, adminFetch } from "./api";

type AdminUser = {
  id?: string;
  name?: string;
  email?: string;
  role?: string;
};

type DashboardStats = {
  totalCustomers: number;
  totalShops: number;
  pendingApprovals: number;
  totalOrders: number;
};

type Page =
  | "overview"
  | "approvals"
  | "shops"
  | "customers"
  | "orders"
  | "analytics"
  | "activityLogs"
  | "settings";

type DashboardProps = {
  user: AdminUser | null;
  stats: DashboardStats | null;
  loadingStats: boolean;
  statsError: string;
  activePage: Page;
  onPageChange: (page: Page) => void;
  onUnauthorized: () => void;
  onLogout: () => void;
};

type RecentActivityRecord = {
  id: string;
  adminId: string;
  action: string;
  description: string;
  createdAt: string;
};

const recentActivityActionLabels: Record<string, string> = {
  admin_login: "Admin login",
  shop_approved: "Shop approved",
  shop_rejected: "Shop rejected",
  shop_deleted: "Shop deleted",
};

function RecentActivity({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [records, setRecords] = useState<RecentActivityRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();

    const fetchRecentActivity = async () => {
      setLoading(true);
      setError("");

      try {
        const data = await adminFetch<{
          success: boolean;
          activityLogs: RecentActivityRecord[];
          message?: string;
        }>("/admin/activity-logs?page=1&limit=5", {
          signal: controller.signal,
        });

        if (!controller.signal.aborted) setRecords(data.activityLogs);
      } catch (requestError) {
        if (controller.signal.aborted) return;

        if (
          requestError instanceof AdminApiError &&
          (requestError.status === 401 || requestError.status === 403)
        ) {
          onUnauthorized();
          return;
        }

        setError(
          requestError instanceof Error
            ? requestError.message
            : "Unable to load recent activity"
        );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    void fetchRecentActivity();
    return () => controller.abort();
  }, [onUnauthorized, refreshVersion]);

  return (
    <section className="content-card" aria-labelledby="recent-activity-title">
      <h2 id="recent-activity-title">Recent Activity</h2>

      {loading ? (
        <p className="activity-logs-loading" role="status">
          Loading recent activity...
        </p>
      ) : error ? (
        <div className="recent-activity-error" role="alert">
          <p>{error}</p>
          <button
            className="secondary-button"
            type="button"
            onClick={() => setRefreshVersion((version) => version + 1)}
          >
            Retry
          </button>
        </div>
      ) : records.length === 0 ? (
        <p className="recent-activity-empty">
          No administrator activity has been recorded yet.
        </p>
      ) : (
        <ul className="recent-activity-list">
          {records.map((record) => (
            <li className="recent-activity-item" key={record.id}>
              <div className="recent-activity-details">
                <p>{record.description}</p>
                <span
                  className={`activity-action-badge ${record.action}`}
                >
                  {recentActivityActionLabels[record.action] ??
                    record.action.replaceAll("_", " ")}
                </span>
              </div>
              <div className="recent-activity-meta">
                <span>Admin #{record.adminId.slice(-8)}</span>
                <time dateTime={record.createdAt}>
                  {new Date(record.createdAt).toLocaleString()}
                </time>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Dashboard({
  user,
  stats,
  loadingStats,
  statsError,
  activePage,
  onPageChange,
  onUnauthorized,
  onLogout,
}: DashboardProps) {
  const navigation = [
    { label: "Overview", page: "overview" as Page },
    { label: "Shop Approvals", page: "approvals" as Page },
    { label: "Shops", page: "shops" as Page },
    { label: "Customers", page: "customers" as Page },
    { label: "Orders", page: "orders" as Page },
    { label: "Analytics", page: "analytics" as Page },
    { label: "Activity Logs", page: "activityLogs" as Page },
    { label: "Settings", page: "settings" as Page },
  ];
  const activeNavigationLabel: Record<Page, string> = {
    overview: "Overview",
    approvals: "Shop Approvals",
    shops: "Shops",
    customers: "Customers",
    orders: "Orders",
    analytics: "Analytics",
    activityLogs: "Activity Logs",
    settings: "Settings",
  };

  return (
    <div className="admin-layout">
      <aside className="sidebar">
        <h2>PrintNAI</h2>
        <p>ADMIN PANEL</p>

        <nav>
          {navigation.map((item) => (
            <button
              key={item.label}
              className={
                activePage === item.page &&
                item.label === activeNavigationLabel[activePage]
                  ? "active"
                  : ""
              }
              onClick={() => onPageChange(item.page)}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <h1>
              {activePage === "overview"
                ? "Dashboard Overview"
                : activePage === "approvals"
                  ? "Shop Approvals"
                  : activePage === "shops"
                    ? "Shops"
                    : activePage === "customers"
                      ? "Customers"
                      : activePage === "orders"
                        ? "Orders"
                        : activePage === "analytics"
                          ? "Analytics"
                          : activePage === "activityLogs"
                            ? "Activity Logs"
                            : "Settings"}
            </h1>
            <p>
              {activePage === "overview"
                ? "Welcome to PrintNAI Administration"
                : activePage === "approvals"
                  ? "Review pending shop applications"
                  : activePage === "shops"
                    ? "Manage registered shops"
                    : activePage === "customers"
                      ? "Manage customer accounts"
                      : activePage === "orders"
                        ? "Review and monitor platform orders"
                        : activePage === "analytics"
                          ? "Platform activity and performance"
                          : activePage === "activityLogs"
                            ? "Review administrator actions"
                            : "Manage platform support contacts"}
            </p>
          </div>

          <div className="admin-profile">
            <span>{user?.name || user?.email || "Admin"}</span>
            <button onClick={onLogout}>Logout</button>
          </div>
        </header>

        {activePage === "overview" && (
          <>
            <section className="stats-grid" aria-label="Dashboard statistics">
              <div className="stat-card">
                <p>Total Customers</p>
                <h2>{loadingStats ? "..." : stats?.totalCustomers ?? "--"}</h2>
              </div>
              <div className="stat-card">
                <p>Total Shops</p>
                <h2>{loadingStats ? "..." : stats?.totalShops ?? "--"}</h2>
              </div>
              <div className="stat-card">
                <p>Pending Approvals</p>
                <h2>
                  {loadingStats ? "..." : stats?.pendingApprovals ?? "--"}
                </h2>
              </div>
              <div className="stat-card">
                <p>Total Orders</p>
                <h2>{loadingStats ? "..." : stats?.totalOrders ?? "--"}</h2>
              </div>
            </section>

            {statsError && (
              <p className="error-message" role="alert">
                {statsError}
              </p>
            )}

            <RecentActivity onUnauthorized={onUnauthorized} />
          </>
        )}

        {activePage === "approvals" && (
          <section className="content-card">
            <ShopApprovals onUnauthorized={onUnauthorized} />
          </section>
        )}

        {activePage === "shops" && (
          <section className="content-card">
            <ShopsManagement onUnauthorized={onUnauthorized} />
          </section>
        )}

        {activePage === "customers" && (
          <section className="content-card">
            <CustomersManagement onUnauthorized={onUnauthorized} />
          </section>
        )}

        {activePage === "orders" && (
          <section className="content-card">
            <OrdersManagement onUnauthorized={onUnauthorized} />
          </section>
        )}

        {activePage === "analytics" && (
          <section className="content-card">
            <Analytics onUnauthorized={onUnauthorized} />
          </section>
        )}

        {activePage === "activityLogs" && (
          <section className="content-card">
            <ActivityLogs onUnauthorized={onUnauthorized} />
          </section>
        )}

        {activePage === "settings" && (
          <section className="content-card">
            <Settings onUnauthorized={onUnauthorized} />
          </section>
        )}
      </main>
    </div>
  );
}

function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(
    Boolean(localStorage.getItem("adminToken"))
  );
  const [adminUser, setAdminUser] = useState<AdminUser | null>(() => {
    try {
      const storedUser = localStorage.getItem("adminUser");
      return storedUser ? (JSON.parse(storedUser) as AdminUser) : null;
    } catch {
      return null;
    }
  });
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const [statsError, setStatsError] = useState("");
  const [activePage, setActivePage] = useState<Page>("overview");

  useEffect(() => {
    const handleLogin = () => {
      const token = localStorage.getItem("adminToken");
      const storedUser = localStorage.getItem("adminUser");

      if (token) {
        setIsAuthenticated(true);
        try {
          setAdminUser(storedUser ? (JSON.parse(storedUser) as AdminUser) : null);
        } catch {
          setAdminUser(null);
        }
      }
    };

    window.addEventListener("admin-login-success", handleLogin);
    return () => window.removeEventListener("admin-login-success", handleLogin);
  }, []);

  const handleLogout = useCallback(() => {
    localStorage.removeItem("adminToken");
    localStorage.removeItem("adminUser");
    setStats(null);
    setStatsError("");
    setAdminUser(null);
    setIsAuthenticated(false);
    setActivePage("overview");
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;

    let active = true;
    const fetchStats = async () => {
      setLoadingStats(true);
      setStatsError("");

      try {
        const data = await adminFetch<{
          success: boolean;
          stats: DashboardStats;
          message?: string;
        }>("/admin/dashboard/stats");

        if (active) setStats(data.stats);
      } catch (error) {
        if (!active) return;
        if (
          error instanceof AdminApiError &&
          (error.status === 401 || error.status === 403)
        ) {
          handleLogout();
          return;
        }
        setStatsError(
          error instanceof Error
            ? error.message
            : "Unable to load dashboard statistics"
        );
      } finally {
        if (active) setLoadingStats(false);
      }
    };

    void fetchStats();
    return () => {
      active = false;
    };
  }, [handleLogout, isAuthenticated]);

  if (!isAuthenticated) {
    return <Login />;
  }

  return (
    <Dashboard
      user={adminUser}
      stats={stats}
      loadingStats={loadingStats}
      statsError={statsError}
      activePage={activePage}
      onPageChange={setActivePage}
      onUnauthorized={handleLogout}
      onLogout={handleLogout}
    />
  );
}

export default App;
