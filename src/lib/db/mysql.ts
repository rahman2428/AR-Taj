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
}

export function isMySqlConfigured() {
  return Boolean(process.env.DATABASE_URL);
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

  const poolOptions: PoolOptions = {
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\/+/, "")),
    timezone: "Z",
    waitForConnections: true,
    connectionLimit: 3,
    maxIdle: 1,
    idleTimeout: 60000,
    queueLimit: 10,
    connectTimeout: 10000
  };

  if (process.env.MYSQL_SSL_CA) {
    poolOptions.ssl = { ca: process.env.MYSQL_SSL_CA };
  } else if (process.env.NODE_ENV === "production") {
    poolOptions.ssl = { rejectUnauthorized: true };
  }

  globalThis.tajMysqlPool = createPool(poolOptions);
  return globalThis.tajMysqlPool;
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
  const [rows] = await getPool().query<OrderJsonRow[]>(
    `SELECT order_json
       FROM restaurant_orders
      WHERE created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 DAY)
      ORDER BY created_at DESC`
  );
  return rows.map((row) => parseOrder(row.order_json));
}

export async function saveRehydratedOrders(orders: RestaurantOrder[]) {
  const connection = await getPool().getConnection();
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

  const connection = await getPool().getConnection();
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
  const connection = await getPool().getConnection();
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
  const pool = getPool();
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
  const [rows] = await getPool().execute<RowDataPacket[]>(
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
