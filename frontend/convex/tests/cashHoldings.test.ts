import { expect, it } from "vitest";
import { api } from "../_generated/api";
import { INTRUDER, NOW, OWNER, newTest, seedUser } from "./setup.helpers";

it("serves only owned sources' display labels for cash positions", async () => {
  const t = newTest();
  const owner = await seedUser(t, OWNER);
  const other = await seedUser(t, INTRUDER);
  const [forexId, savingsId, foreignId] = await t.run(async ({ db }) => {
    const position = {
      userId: OWNER,
      symbol: "USD",
      assetType: "forex",
      quantity: 1,
      currency: "USD",
      investmentCategory: "cash",
      investmentSubcategory: "forex",
      createdAt: NOW,
    };
    return [
      await db.insert("brokerPositions", { ...position, accountId: owner.brokerAccounts![0] }),
      await db.insert("bitpandaHoldings", {
        ...position,
        connectionId: owner.bitpandaConnections![0],
        symbol: "EUR",
        assetType: "fiat",
        currency: "EUR",
        investmentSubcategory: "savings-accounts",
      }),
      await db.insert("brokerPositions", { ...position, accountId: other.brokerAccounts![0] }),
    ];
  });
  const view = await t.withIdentity({ subject: OWNER }).query(api.categories.getCashHoldings, {});
  const foreign = view?.brokerCash.find((row) => row._id === foreignId);
  expect(foreign?.accountName).toBeUndefined();
  expect(foreign?.institutionName).toBeUndefined();
  expect(view?.brokerCash.find((row) => row._id === forexId)).toMatchObject({
    provider: "snaptrade",
    institutionName: "Demo Broker",
    accountName: "Depot",
  });
  expect(view?.brokerCash.find((row) => row._id === savingsId)).toMatchObject({
    provider: "bitpanda",
    institutionName: "Bitpanda",
    accountName: "Demo",
  });
});
