import mongoose from "mongoose";

/** Immutable snapshot of a financial document removed via an approved delete flow. */
const deletedDocumentSchema = new mongoose.Schema(
  {
    companyId: { type: mongoose.Schema.Types.ObjectId, required: true },
    branchId: { type: mongoose.Schema.Types.ObjectId },
    financialYearId: { type: mongoose.Schema.Types.ObjectId },
    documentType: { type: String, required: true },
    documentId: { type: mongoose.Schema.Types.ObjectId, required: true },
    documentNo: { type: String },
    snapshot: { type: mongoose.Schema.Types.Mixed, required: true },
    deletedBy: { type: mongoose.Schema.Types.ObjectId },
    deletedByRole: { type: String },
    reason: { type: String },
  },
  { timestamps: true }
);

deletedDocumentSchema.index({ companyId: 1, documentType: 1, createdAt: -1 });

export default mongoose.model("DeletedDocument", deletedDocumentSchema);
