import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { isMySqlConfigured, recordPaymentHistoryEvent } from "@/lib/db/mysql";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  if (!webhookSecret) {
    return NextResponse.json(
      { error: "RAZORPAY_WEBHOOK_SECRET is not configured." },
      { status: 503 }
    );
  }
  if (!isMySqlConfigured()) {
    return NextResponse.json(
      { error: "DATABASE_URL is required to record payment webhooks." },
      { status: 503 }
    );
  }

  try {
    const bodyText = await request.text();
    const signature = request.headers.get("x-razorpay-signature") || "";

    const expectedSignature = crypto
      .createHmac("sha256", webhookSecret)
      .update(bodyText)
      .digest("hex");

    const expectedBuffer = Buffer.from(expectedSignature, "utf8");
    const providedBuffer = Buffer.from(signature, "utf8");
    const isValid =
      expectedBuffer.length === providedBuffer.length &&
      crypto.timingSafeEqual(expectedBuffer, providedBuffer);

    if (!isValid) {
      return NextResponse.json({ error: "Invalid webhook signature." }, { status: 400 });
    }

    const payload = JSON.parse(bodyText) as {
      event?: string;
      payload?: {
        payment?: { entity?: Record<string, unknown> };
        order?: { entity?: Record<string, unknown> };
      };
    };
    const eventType = payload.event;
    const isPaymentEvent = eventType?.startsWith("payment.") ?? false;
    const isPaidOrderEvent = eventType === "order.paid";
    if (eventType && (isPaymentEvent || isPaidOrderEvent)) {
      const entity = payload.payload?.payment?.entity ?? payload.payload?.order?.entity;
      const paymentId = typeof entity?.id === "string" && isPaymentEvent ? entity.id : null;
      const orderId =
        typeof entity?.order_id === "string"
          ? entity.order_id
          : isPaidOrderEvent && typeof entity?.id === "string"
            ? entity.id
            : null;
      const eventId = request.headers.get("x-razorpay-event-id");
      const eventKey =
        eventId && eventId.length <= 170
          ? `razorpay:${eventId}`
          : `razorpay:${crypto.createHash("sha256").update(bodyText).digest("hex")}`;
      const amount =
        typeof entity?.amount === "number"
          ? entity.amount
          : typeof entity?.amount_paid === "number"
            ? entity.amount_paid
            : null;

      await recordPaymentHistoryEvent({
        eventKey,
        eventType,
        transactionId: paymentId,
        gatewayOrderId: orderId,
        gatewayPaymentId: paymentId,
        status: typeof entity?.status === "string" ? entity.status : null,
        amountMinor: amount,
        currency: typeof entity?.currency === "string" ? entity.currency : null,
        paymentMethod: typeof entity?.method === "string" ? entity.method : null,
        signatureVerified: true,
        details: { source: "razorpay_webhook" }
      });
    }

    return NextResponse.json({ status: "success", received: true }, { status: 200 });
  } catch (error) {
    console.error("[razorpay-webhook] Failed to validate or persist event:", error);
    return NextResponse.json(
      { error: "Failed to persist the verified Razorpay event." },
      { status: 500 }
    );
  }
}
