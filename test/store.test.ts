import { describe, expect, it, vi } from "vitest";
import { pruneState, runAction, emptyState } from "../src/airline-store";
import type { StoredOffer, StoreState } from "../src/types";

function fresh(): StoreState {
  return JSON.parse(JSON.stringify(emptyState));
}

describe("airshopping + book + pay flow", () => {
  it("keeps each same-millisecond offer and its fare available for pricing", () => {
    const state = fresh();
    const search = {
      op: "airshopping",
      from: "LHR",
      to: "CDG",
      departureDate: "2027-01-11",
    } as const;
    const clock = vi.spyOn(Date, "now").mockReturnValue(1797080000000);
    let draw = 0;
    const random = vi.spyOn(Math, "random").mockImplementation(() => {
      const index = draw++;
      // The legacy ID generator used these draws for the first two offer IDs.
      return index === 4 || index === 19 ? 0.47517 : (index + 1) / 1000;
    });

    try {
      const first = runAction(state, search).offers as StoredOffer[];
      const second = runAction(state, search).offers as StoredOffer[];
      const offers = [...first, ...second];
      expect(new Set(offers.map((offer) => offer.offerId)).size).toBe(offers.length);
      for (const offer of offers) {
        const fare = offer.flight.fareOptions[0];
        const priced = runAction(state, { op: "offerprice", offerId: offer.offerId, offerItemId: fare.fareId });
        expect(priced.totalAmount).toBe(fare.price);
      }
    } finally {
      random.mockRestore();
      clock.mockRestore();
    }
  });

  it("rejects an order for an unknown fare without creating a booking", () => {
    const state = fresh();
    const search = runAction(state, {
      op: "airshopping",
      from: "LHR",
      to: "CDG",
      departureDate: "2027-01-11",
    });
    const [offer] = search.offers as StoredOffer[];
    const created = runAction(state, {
      op: "ordercreate",
      offerId: offer.offerId,
      offerItemId: "missing-offer-item",
      passengers: [],
    });

    expect(created).toEqual({ error: "Offer item not found", code: "OFFER_ITEM_NOT_FOUND" });
    expect(state.bookings).toEqual({});
  });

  it("creates offers and completes booking payment", () => {
    const state = fresh();
    const shop = runAction(state, {
      op: "airshopping",
      from: "SFO",
      to: "LAX",
      departureDate: "2026-07-01",
    });
    expect(shop.offers).toBeDefined();
    const offers = shop.offers as { offerId: string; flight: { fareOptions: { fareId: string; price: number }[] } }[];
    expect(offers.length).toBe(10);
    const offerId = offers[0].offerId;
    const fareId = offers[0].flight.fareOptions[0].fareId;

    const priced = runAction(state, { op: "offerprice", offerId, offerItemId: fareId });
    expect(priced.totalAmount).toBeGreaterThan(0);

    const created = runAction(state, {
      op: "ordercreate",
      offerId,
      offerItemId: fareId,
      passengers: [
        {
          passengerType: "ADULT",
          firstName: "E2E",
          lastName: "SoftProbe",
          documentType: "PASSPORT",
          documentNumber: "SP123",
        },
      ],
    });
    const booking = created.booking as { bookingId: string; paymentInfo: { paymentStatus: string } };
    expect(booking.bookingId).toMatch(/^BK/);
    expect(booking.paymentInfo.paymentStatus).toBe("PENDING");

    const paid = runAction(state, {
      op: "orderchange_payment",
      bookingId: booking.bookingId,
      amount: 800,
      currency: "USD",
      paymentMethod: "CREDIT_CARD",
    });
    expect(paid.status).toBe("SUCCESS");
  });
});

describe("state retention", () => {
  it("prunes old offers after many searches", () => {
    const state = fresh();
    for (let i = 0; i < 100; i++) {
      runAction(state, {
        op: "airshopping",
        from: "SEA",
        to: "LAS",
        departureDate: "2026-07-01",
      });
      pruneState(state);
    }
    expect(Object.keys(state.offers).length).toBeLessThanOrEqual(200);
    expect(new TextEncoder().encode(JSON.stringify(state)).byteLength).toBeLessThan(500_000);
  });
});

describe("refund rules", () => {
  it("rejects unpaid booking refund", () => {
    const state = fresh();
    const shop = runAction(state, {
      op: "airshopping",
      from: "JFK",
      to: "MIA",
      departureDate: "2026-08-01",
    });
    const offer = (shop.offers as { offerId: string; flight: { fareOptions: { fareId: string }[] } }[])[0];
    const created = runAction(state, {
      op: "ordercreate",
      offerId: offer.offerId,
      offerItemId: offer.flight.fareOptions[0].fareId,
      passengers: [{ passengerType: "ADULT", firstName: "A", lastName: "B", documentType: "P", documentNumber: "1" }],
    });
    const booking = created.booking as { bookingId: string; confirmationNumber: string };
    const refund = runAction(state, {
      op: "ordercancel",
      bookingId: booking.bookingId,
      confirmationNumber: booking.confirmationNumber,
      passengerLastName: "B",
      refundReason: "PERSONAL_REASON",
    });
    expect(refund.status).toBe("FAILED");
  });
});
