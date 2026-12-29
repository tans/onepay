import { MongoClient, ObjectId, type Db } from "mongodb";
import dotenv from "dotenv";

dotenv.config()

let client: MongoClient | null = null;
let db: Db | null = null;
let connectPromise: Promise<void> | null = null;

function ensureDb() {
    const uri = process.env.MONGODB_URI;
    const name = process.env.MONGO_DB;
    if (!uri || !name) {
        throw new Error("Missing env: MONGODB_URI and/or MONGO_DB");
    }
    if (!client) {
        const serverSelectionTimeoutMS = Number(process.env.MONGO_SERVER_SELECTION_TIMEOUT_MS || 3000);
        client = new MongoClient(uri, { serverSelectionTimeoutMS });
    }
    if (!db) db = client.db(name);
    return db;
}

export default {
    get onepay() {
        return ensureDb().collection("onepay");
    },
    get merchants() { return ensureDb().collection("merchants"); },
    get paymentLinks() { return ensureDb().collection("payment_links"); },
    get merchantSessions() { return ensureDb().collection("merchant_sessions"); },
    get merchantStates() { return ensureDb().collection("merchant_states"); },
    async connect() {
        ensureDb();
        if (!client) return;
        if (!connectPromise) connectPromise = client.connect();
        await connectPromise;
    },
    ObjectId: ObjectId,
}
