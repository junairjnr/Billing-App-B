import ApiError from "./ApiError.js";
import { escapeRegex } from "./escapeRegex.js";
import { sessionOpts } from "./withTransaction.js";
import DeletedDocument from "../modules/audit/deletedDocument.model.js";

/** "PKS/WH/26-27/150" -> "PKS/WH/26-27/" */
export const documentNumberPrefix = (documentNo = "") =>
  String(documentNo).split("/").slice(0, -1).join("/") + "/";

/**
 * Only the LAST document of a series may be deleted, so numbering stays continuous
 * (150 deleted -> next new one is 150 again). "Last" uses the same lookup as
 * documentNumber.service (company + FY [+ salesType], number prefix, createdAt/_id desc).
 */
export const assertLatestDocument = async ({
  Model, numberField, doc, scope, label, session,
}) => {
  const prefix = documentNumberPrefix(doc[numberField]);
  const last = await Model.findOne(
    {
      ...scope,
      [numberField]: { $regex: new RegExp(`^${escapeRegex(prefix)}`, "i") },
    },
    { _id: 1, [numberField]: 1 },
    { sort: { createdAt: -1, _id: -1 } }
  ).session(session ?? null);

  if (!last || String(last._id) !== String(doc._id)) {
    throw new ApiError(
      400,
      `Only the latest ${label} can be deleted${last ? ` (latest is ${last[numberField]})` : ""}. ` +
        "This keeps the numbering continuous."
    );
  }
};

export const saveDeletedSnapshot = async (
  { companyId, branchId, financialYearId, documentType, doc, documentNo, userId, userRole, reason },
  session
) =>
  DeletedDocument.create(
    [{
      companyId, branchId, financialYearId,
      documentType,
      documentId: doc._id,
      documentNo,
      snapshot: doc.toObject(),
      deletedBy: userId,
      deletedByRole: userRole,
      reason: typeof reason === "string" ? reason.slice(0, 500) : undefined,
    }],
    sessionOpts(session)
  );
