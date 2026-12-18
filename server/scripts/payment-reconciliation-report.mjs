import { MongoClient } from "mongodb";
import { inspectPaymentRecord } from "../src/services/paymentReconciliation.ts";

const DATABASE = "printnai_security_test";
const HOST = "127.0.0.1";
const PORT = "27018";
const forbiddenEnvironment = [
    "DATABASE_URL", "DB_URI", "DB_URL", "MONGO_URL", "MONGO_URI",
    "MONGODB_URL", "MONGO_CONNECTION_STRING", "DOTENV_CONFIG_PATH",
    "NODE_OPTIONS", "NODE_PATH", "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET",
];

function requireIsolatedConfiguration() {
    const configuredUri = process.env.MONGODB_URI;
    if (
        process.env.SECURITY_TEST_ENABLED !== "true" ||
        process.env.NODE_ENV !== "test" ||
        typeof configuredUri !== "string" ||
        process.env.HOST !== HOST ||
        process.env.PORT !== "4101"
    ) {
        throw new Error("Read-only payment report requires the approved isolated test configuration.");
    }
    let parsedUri;
    try { parsedUri = new URL(configuredUri); }
    catch { throw new Error("Read-only payment report received an invalid database target."); }
    if (
        parsedUri.protocol !== "mongodb:" ||
        parsedUri.hostname !== HOST ||
        parsedUri.port !== PORT ||
        parsedUri.pathname !== `/${DATABASE}` ||
        parsedUri.username || parsedUri.password ||
        parsedUri.search || parsedUri.hash
    ) {
        throw new Error("Read-only payment report refused a database target outside the approved host, port, and database.");
    }
    for (const name of forbiddenEnvironment) {
        if (process.env[name] !== undefined) {
            throw new Error(`Read-only payment report refuses inherited ${name}.`);
        }
    }
    return configuredUri;
}

const approvedUri = requireIsolatedConfiguration();
const client = new MongoClient(approvedUri, { serverSelectionTimeoutMS: 5000 });
try {
    await client.connect();
    const database = client.db(DATABASE);
    const collectionExists = (await database.listCollections({ name: "orders" }, { nameOnly: true }).toArray()).length === 1;
    if (!collectionExists) {
        process.stdout.write("Read-only payment reconciliation: orders collection is absent; 0 records examined.\n");
    } else {
        const findingsByType = new Map();
        let examined = 0;
        const cursor = database.collection("orders").find({}, {
            projection: {
                _id: 1, status: 1, payment_status: 1, payment_method: 1,
                razorpay_order_id: 1, razorpay_payment_id: 1, payment_utr: 1,
                payment_claims: 1,
            },
        });
        for await (const order of cursor) {
            examined += 1;
            for (const finding of inspectPaymentRecord(order)) {
                findingsByType.set(finding, (findingsByType.get(finding) ?? 0) + 1);
            }
        }
        const findings = [...findingsByType.entries()].sort(([left], [right]) => left.localeCompare(right));
        process.stdout.write(`Read-only payment reconciliation examined ${examined} local orders.\n`);
        process.stdout.write("This report checks local record consistency only; it does not verify provider settlement or bank transfer.\n");
        if (findings.length === 0) process.stdout.write("No local payment/order consistency findings.\n");
        else for (const [finding, count] of findings) process.stdout.write(`REVIEW ${finding}: ${count}\n`);
    }
} finally {
    await client.close();
}
