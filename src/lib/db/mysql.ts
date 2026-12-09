import {
  createPool,
  type Pool,
  type PoolConnection,
  type PoolOptions,
  type RowDataPacket
} from "mysql2/promise";
import type { OrderStatus, RestaurantOrder } from "@/lib/menu/types";

interface OrderJsonRow extends RowDataPacket {
  order_json: unknown;
}

interface PaymentOrderRow extends RowDataPacket {
  order_id: string;
  order_json: unknown;
}

export interface PaymentHistoryEvent {
  eventKey: string;
  eventType: string;
  transactionId?: string | null;
  gatewayOrderId?: string | null;
  gatewayPaymentId?: string | null;
  status?: string | null;
  amountMinor?: number | null;
  currency?: string | null;
  paymentMethod?: string | null;
  signatureVerified: boolean;
  details?: Record<string, string | number | boolean | null>;
}

declare global {
  var tajMysqlPool: Pool | undefined;
  var tajMysqlSchemaSetup: Promise<void> | undefined;
}

export function isMySqlConfigured() {
  return Boolean(process.env.DATABASE_URL);
}

export function getMySqlSetupDiagnosis(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  const code =
    error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? error.code
      : "";

  if (message.includes("points to the MySQL system schema")) {
    return "DATABASE_URL selects a MySQL system schema. Change its database name to the application database created by your MySQL provider.";
  }
  if (message.includes("must include the name of an application database")) {
    return "DATABASE_URL is missing its database name. Add the application database name after the host and port.";
  }
  if (message.includes("MYSQL_SSL_CA must contain PEM certificate contents")) {
    return "MYSQL_SSL_CA must contain the TiDB CA certificate text, including its BEGIN and END CERTIFICATE lines. Do not enter a local file path.";
  }

  switch (code) {
    case "ER_ACCESS_DENIED_ERROR":
      return "MySQL rejected the username or password. Check the DATABASE_URL credentials and URL-encode special characters.";
    case "ER_BAD_DB_ERROR":
      return "The database named in DATABASE_URL does not exist. Create that database, then use its exact name in DATABASE_URL.";
    case "ER_DBACCESS_DENIED_ERROR":
    case "ER_TABLEACCESS_DENIED_ERROR":
      return "The MySQL user lacks permissions. Grant access to the selected database, including CREATE, SELECT, INSERT, UPDATE, and INDEX privileges.";
    case "ENOTFOUND":
    case "EAI_AGAIN":
    case "ECONNREFUSED":
    case "ETIMEDOUT":
    case "ECONNRESET":
      return "Vercel cannot reach the MySQL server. Check the host and port, enable provider access from Vercel, and verify any IP allowlist or network restrictions.";
    case "HANDSHAKE_SSL_ERROR":
    case "ERR_SSL_CERTIFICATE_VERIFY_FAILED":
    case "CERT_HAS_EXPIRED":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
      return "The MySQL TLS certificate could not be verified. Check your provider's TLS instructions and configure MYSQL_SSL_CA with its trusted CA certificate if required.";
    default:
      return code
        ? `MySQL setup failed (${code}). Check DATABASE_URL, database permissions, provider network access, and TLS configuration.`
        : "MySQL setup failed. Check DATABASE_URL, database permissions, provider network access, and TLS configuration.";
  }
}

function getPool() {
  if (globalThis.tajMysqlPool) {
    return globalThis.tajMysqlPool;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to persist orders and payment history.");
  }

  const url = new URL(databaseUrl);
  if (url.protocol !== "mysql:") {
    throw new Error("DATABASE_URL must use the mysql:// protocol.");
  }

  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (!database) {
    throw new Error("DATABASE_URL must include the name of an application database.");
  }
  if (["information_schema", "mysql", "performance_schema", "sys"].includes(database.toLowerCase())) {
    throw new Error(
      `DATABASE_URL points to the MySQL system schema "${database}". Create a separate application database and point DATABASE_URL to it.`
    );
  }

  const poolOptions: PoolOptions = {
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
    timezone: "Z",
    waitForConnections: true,
    connectionLimit: 3,
    maxIdle: 1,
    idleTimeout: 60000,
    queueLimit: 10,
    connectTimeout: 10000
  };

  const mysqlSslCa = process.env.MYSQL_SSL_CA?.trim();
  if (mysqlSslCa) {
    if (!mysqlSslCa.includes("-----BEGIN CERTIFICATE-----") || !mysqlSslCa.includes("-----END CERTIFICATE-----")) {
      throw new Error("MYSQL_SSL_CA must contain PEM certificate contents, not a file path.");
    }
    poolOptions.ssl = { ca: mysqlSslCa, rejectUnauthorized: true };
  } else if (process.env.NODE_ENV === "production") {
    poolOptions.ssl = { rejectUnauthorized: true };
  }

  globalThis.tajMysqlPool = createPool(poolOptions);
  return globalThis.tajMysqlPool;
}

async function getReadyPool() {
  const pool = getPool();
  if (!globalThis.tajMysqlSchemaSetup) {
    globalThis.tajMysqlSchemaSetup = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS restaurant_orders (
          order_id VARCHAR(64) NOT NULL,
          transaction_id VARCHAR(128) NULL,
          gateway_order_id VARCHAR(128) NULL,
          gateway_payment_id VARCHAR(128) NULL,
          customer_token VARCHAR(80) NULL,
          total_inr DECIMAL(12, 2) NOT NULL,
          order_json JSON NOT NULL,
          created_at DATETIME(3) NOT NULL,
          updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
            ON UPDATE CURRENT_TIMESTAMP(3),
          PRIMARY KEY (order_id),
          UNIQUE KEY uq_restaurant_orders_transaction_id (transaction_id),
          KEY idx_restaurant_orders_created_at (created_at),
          KEY idx_restaurant_orders_gateway_order_id (gateway_order_id),
          KEY idx_restaurant_orders_gateway_payment_id (gateway_payment_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS payment_history (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          event_key VARCHAR(191) NOT NULL,
          order_id VARCHAR(64) NULL,
          transaction_id VARCHAR(128) NULL,
          gateway_order_id VARCHAR(128) NULL,
          gateway_payment_id VARCHAR(128) NULL,
          event_type VARCHAR(80) NOT NULL,
          status VARCHAR(40) NULL,
          amount_minor BIGINT UNSIGNED NULL,
          currency CHAR(3) NULL,
          payment_method VARCHAR(40) NULL,
          signature_verified TINYINT(1) NOT NULL DEFAULT 0,
          details_json JSON NULL,
          created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
          PRIMARY KEY (id),
          UNIQUE KEY uq_payment_history_event_key (event_key),
          KEY idx_payment_history_order_id (order_id),
          KEY idx_payment_history_transaction_id (transaction_id),
          KEY idx_payment_history_gateway_order_id (gateway_order_id),
          KEY idx_payment_history_gateway_payment_id (gateway_payment_id),
          KEY idx_payment_history_created_at (created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
    })().catch((error: unknown) => {
      globalThis.tajMysqlSchemaSetup = undefined;
      throw error;
    });
  }

  await globalThis.tajMysqlSchemaSetup;
  return pool;
}

export async function initializeMySql() {
  await getReadyPool();
}

function parseOrder(value: unknown): RestaurantOrder {
  const parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("orderId" in parsed) ||
    typeof parsed.orderId !== "string" ||
    !("createdAt" in parsed) ||
    typeof parsed.createdAt !== "string" ||
    !("items" in parsed) ||
    !Array.isArray(parsed.items)
  ) {
    throw new Error("A stored MySQL order has an invalid JSON document.");
  }

  return parsed as RestaurantOrder;
}

function serializeDetails(details?: PaymentHistoryEvent["details"]) {
  return details ? JSON.stringify(details) : null;
}

async function insertPaymentEvent(
  connection: Pool | PoolConnection,
  event: PaymentHistoryEvent,
  orderId?: string | null
) {
  await connection.execute(
    `INSERT IGNORE INTO payment_history
      (event_key, order_id, transaction_id, gateway_order_id, gateway_payment_id,
       event_type, status, amount_minor, currency, payment_method, signature_verified, details_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      event.eventKey,
      orderId ?? null,
      event.transactionId ?? null,
      event.gatewayOrderId ?? null,
      event.gatewayPaymentId ?? null,
      event.eventType,
      event.status ?? null,
      event.amountMinor ?? null,
      event.currency?.toUpperCase() ?? null,
      event.paymentMethod ?? null,
      event.signatureVerified ? 1 : 0,
      serializeDetails(event.details)
    ]
  );
}

export async function listRecentOrders(): Promise<RestaurantOrder[]> {
  const pool = await getReadyPool();
  const [rows] = await pool.query<OrderJsonRow[]>(
    `SELECT order_json
       FROM restaurant_orders
      WHERE created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 DAY)
      ORDER BY created_at DESC`
  );
  return rows.map((row) => parseOrder(row.order_json));
}

export async function saveRehydratedOrders(orders: RestaurantOrder[]) {
  const pool = await getReadyPool();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    for (const order of orders) {
      await connection.execute(
        `INSERT INTO restaurant_orders
          (order_id, transaction_id, customer_token, total_inr, order_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
          transaction_id = VALUES(transaction_id),
          customer_token = VALUES(customer_token),
          total_inr = VALUES(total_inr),
          order_json = VALUES(order_json)`,
        [
          order.orderId,
          order.transactionId ?? null,
          order.customerToken ?? null,
          order.totalInr,
          JSON.stringify(order),
          new Date(order.createdAt)
        ]
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function createOrderWithPayment(
  order: RestaurantOrder,
  gatewayOrderId?: string
): Promise<RestaurantOrder> {
  if (!order.transactionId) {
    throw new Error("A verified transaction ID is required to save a paid order.");
  }

  const pool = await getReadyPool();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [existingRows] = await connection.execute<PaymentOrderRow[]>(
      "SELECT order_id, order_json FROM restaurant_orders WHERE transaction_id = ? LIMIT 1 FOR UPDATE",
      [order.transactionId]
    );
    if (existingRows[0]) {
      await connection.commit();
      return parseOrder(existingRows[0].order_json);
    }

    await connection.execute(
      `INSERT INTO restaurant_orders
        (order_id, transaction_id, gateway_order_id, gateway_payment_id, customer_token,
         total_inr, order_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        order.orderId,
        order.transactionId,
        gatewayOrderId ?? null,
        order.transactionId,
        order.customerToken ?? null,
        order.totalInr,
        JSON.stringify(order),
        new Date(order.createdAt)
      ]
    );

    await connection.execute(
      `UPDATE payment_history
          SET order_id = ?
        WHERE order_id IS NULL
          AND ((? IS NOT NULL AND gateway_order_id = ?)
            OR gateway_payment_id = ? OR transaction_id = ?)`,
      [
        order.orderId,
        gatewayOrderId ?? null,
        gatewayOrderId ?? null,
        order.transactionId,
        order.transactionId
      ]
    );

    await insertPaymentEvent(
      connection,
      {
        eventKey: `checkout:${order.transactionId}`,
        eventType: "checkout.payment_verified",
        transactionId: order.transactionId,
        gatewayOrderId,
        gatewayPaymentId: order.transactionId,
        status: "verified",
        amountMinor: Math.round(order.totalInr * 100),
        currency: "INR",
        paymentMethod: order.paymentMethod ?? "razorpay",
        signatureVerified: true,
        details: { source: "verified_checkout" }
      },
      order.orderId
    );

    await connection.commit();
    return order;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function updateOrderStatus(
  orderId: string,
  status: OrderStatus
): Promise<RestaurantOrder | null> {
  const pool = await getReadyPool();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute<OrderJsonRow[]>(
      "SELECT order_json FROM restaurant_orders WHERE order_id = ? LIMIT 1 FOR UPDATE",
      [orderId]
    );
    if (!rows[0]) {
      await connection.commit();
      return null;
    }

    const order = parseOrder(rows[0].order_json);
    const updatedOrder: RestaurantOrder = { ...order, status };
    await connection.execute(
      "UPDATE restaurant_orders SET order_json = ? WHERE order_id = ?",
      [JSON.stringify(updatedOrder), orderId]
    );
    await connection.commit();
    return updatedOrder;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function recordPaymentHistoryEvent(event: PaymentHistoryEvent) {
  const pool = await getReadyPool();
  let orderId: string | null = null;
  if (event.gatewayOrderId || event.gatewayPaymentId || event.transactionId) {
    const [rows] = await pool.execute<RowDataPacket[]>(
      `SELECT order_id
         FROM restaurant_orders
        WHERE (? IS NOT NULL AND gateway_order_id = ?)
           OR (? IS NOT NULL AND gateway_payment_id = ?)
           OR (? IS NOT NULL AND transaction_id = ?)
        LIMIT 1`,
      [
        event.gatewayOrderId ?? null,
        event.gatewayOrderId ?? null,
        event.gatewayPaymentId ?? null,
        event.gatewayPaymentId ?? null,
        event.transactionId ?? null,
        event.transactionId ?? null
      ]
    );
    if (rows[0] && typeof rows[0].order_id === "string") {
      orderId = rows[0].order_id;
    }
  }

  await insertPaymentEvent(pool, event, orderId);
}

export async function matchesRecordedPaymentAmount(gatewayOrderId: string, totalInr: number) {
  const pool = await getReadyPool();
  const [rows] = await pool.execute<RowDataPacket[]>(
    `SELECT amount_minor
       FROM payment_history
      WHERE gateway_order_id = ? AND event_type = 'payment.order_created'
      ORDER BY id DESC
      LIMIT 1`,
    [gatewayOrderId]
  );
  if (!rows[0]) {
    return false;
  }

  const amountMinor = Number(rows[0].amount_minor);
  return Number.isSafeInteger(amountMinor) && amountMinor === Math.round(totalInr * 100);
}
