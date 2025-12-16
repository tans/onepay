import { MongoClient, ObjectId, type Db } from "mongodb";
import dotenv from "dotenv";

dotenv.config()

let client: MongoClient | null = null;
let db: Db | null = null;

function ensureDb() {
    const uri = process.env.MONGODB_URI;
    const name = process.env.MONGO_DB;
    if (!uri || !name) {
        throw new Error("Missing env: MONGODB_URI and/or MONGO_DB");
    }
    if (!client) client = new MongoClient(uri);
    if (!db) db = client.db(name);
    return db;
}

export default {
    get onepay() {
        return ensureDb().collection("onepay");
    },
    ObjectId: ObjectId,
}
