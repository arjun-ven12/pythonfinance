const prisma = require("../services/prisma");
const { ownedWhere, requireUserId } = require("./ownership");

function list(userId, where = {}) {
  return prisma.run((db) =>
    db.trade.findMany({
      where: ownedWhere(userId, where),
      orderBy: { createdAt: "desc" },
    })
  );
}

async function listPaper(userId) {
  const legacyPrefix = "paper-approval:";
  const [fills, legacy] = await prisma.run((db) => Promise.all([
    db.paperTrade.findMany({
      where: ownedWhere(userId),
      select: {
        id: true, approvalRequestId: true, symbol: true, side: true, status: true,
        orderType: true, quantity: true, fillPrice: true, fee: true, filledAt: true, createdAt: true,
      },
      orderBy: { filledAt: "desc" },
    }),
    db.trade.findMany({
      where: ownedWhere(userId, { source: { startsWith: legacyPrefix } }),
      orderBy: { createdAt: "desc" },
    }),
  ]));
  const approvals = new Set(fills.map(({ approvalRequestId }) => approvalRequestId).filter(Boolean));
  const trades = fills.map((fill) => ({
    ...fill,
    entryPrice: fill.fillPrice,
    fees: fill.fee,
    openedAt: fill.filledAt,
    updatedAt: fill.filledAt,
    source: fill.approvalRequestId ? legacyPrefix + fill.approvalRequestId : "paper",
  }));
  return [...trades, ...legacy.filter(({ source }) => !approvals.has(source.slice(legacyPrefix.length)))]
    .sort((left, right) => +new Date(right.filledAt || right.openedAt || right.createdAt) -
      +new Date(left.filledAt || left.openedAt || left.createdAt));
}

function create(data, userId) {
  return prisma.run((db) =>
    db.trade.create({
      data: { ...data, userId: requireUserId(userId) },
    })
  );
}

function update(id, data, userId) {
  return prisma.run((db) =>
    db.trade.updateMany({
      where: ownedWhere(userId, { id }),
      data,
    })
  );
}

module.exports = { create, list, listPaper, update };
