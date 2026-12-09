import { NextResponse } from "next/server";
import Razorpay from "razorpay";
import {
  initializeMySql,
  isMySqlConfigured,
  recordPaymentHistoryEvent
} from "@/lib/db/mysql";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    if (!isMySqlConfigured() && process.env.NODE_ENV === "production") {
      return NextResponse.json(
        { error: "DATABASE_URL must be configured before accepting payments." },
        { status: 503 }
      );
    }

    if (isMySqlConfigured()) {
      try {
        await initializeMySql();
      } catch (error) {
        console.error("[payment-order] Failed to initialize MySQL schema:", error);
        return NextResponse.json(
          {
            error:
              "Could not prepare payment storage. Check that DATABASE_URL points to your application database (not a system schema) and that its user can create tables."
          },
          { status: 503 }
        );
      }
    }

    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    const { totalInr } = (await request.json().catch(() => ({}))) as { totalInr?: number };

    if (
      typeof totalInr !== "number" ||
      !Number.isFinite(totalInr) ||
      totalInr <= 0
    ) {
      return NextResponse.json(
        { error: "Valid totalInr amount is required." },
        { status: 400 }
      );
    }

    // If Razorpay environment keys are present, generate official gateway order
    if (keyId && keySecret) {
      const instance = new Razorpay({
        key_id: keyId,
        key_secret: keySecret
      });

      const options = {
        amount: Math.round(totalInr * 100), // Razorpay operates in paise
        currency: "INR",
        receipt: `zm_rcpt_${Date.now().toString(36)}`,
        notes: {
          system: "Zoom AR Dining"
        }
      };

      const gatewayOrder = await instance.orders.create(options);
      const gatewayAmountMinor = Number(gatewayOrder.amount);
      if (
        !Number.isSafeInteger(gatewayAmountMinor) ||
        gatewayAmountMinor !== Math.round(totalInr * 100)
      ) {
        throw new Error("Razorpay created an order with an unexpected payment amount.");
      }

      if (isMySqlConfigured()) {
        await recordPaymentHistoryEvent({
          eventKey: `razorpay-order:${gatewayOrder.id}`,
          eventType: "payment.order_created",
          gatewayOrderId: gatewayOrder.id,
          status: "created",
          amountMinor: gatewayAmountMinor,
          currency: gatewayOrder.currency,
          signatureVerified: false,
          details: { source: "checkout_initialization" }
        });
      }

      return NextResponse.json({
        isConfigured: true,
        gatewayOrderId: gatewayOrder.id,
        amount: gatewayOrder.amount,
        currency: gatewayOrder.currency,
        keyId
      });
    }

    return NextResponse.json(
      { error: "Razorpay is not configured. Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET." },
      { status: 503 }
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to initiate Razorpay gateway order." },
      { status: 500 }
    );
  }
}
