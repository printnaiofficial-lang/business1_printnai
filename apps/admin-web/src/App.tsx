
import "./App.css";
import Login from "./Login";

function Dashboard() {
  return (
    <div className="admin-layout">
      <aside className="sidebar">
        <h2>PrintNAI</h2>
        <p>ADMIN PANEL</p>

        <nav>
          <a className="active" href="#">Overview</a>
          <a href="#">Shop Approvals</a>
          <a href="#">Shops</a>
          <a href="#">Customers</a>
          <a href="#">Orders</a>
          <a href="#">Analytics</a>
          <a href="#">Activity Logs</a>
          <a href="#">Settings</a>
        </nav>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <h1>Dashboard Overview</h1>
            <p>Welcome to PrintNAI Administration</p>
          </div>
          <div className="admin-profile">
            <span>Admin</span>
          </div>
        </header>

        <section className="stats-grid">
          <div className="stat-card">
            <p>Total Customers</p>
            <h2>--</h2>
          </div>

          <div className="stat-card">
            <p>Total Shops</p>
            <h2>--</h2>
          </div>

          <div className="stat-card">
            <p>Pending Approvals</p>
            <h2>--</h2>
          </div>

          <div className="stat-card">
            <p>Total Orders</p>
            <h2>--</h2>
          </div>
        </section>

        <section className="content-card">
          <h2>Recent Activity</h2>
          <p>Platform activities will appear here.</p>
        </section>
      </main>
    </div>
  );
}

function App() {
  return <Login />;
}

export default App;
