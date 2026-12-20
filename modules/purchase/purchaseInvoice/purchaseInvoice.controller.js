import asyncHandler from "../../../utils/asyncHandler.js";
import ApiResponse  from "../../../utils/ApiResponse.js";
import * as purchaseService from "./purchaseInvoice.services.js";

const getAll = asyncHandler(async (req, res) => {
  const { page, limit, search, warehouseId, vendorId, dateFrom, dateTo, status } =
    req.query;
  const data = await purchaseService.getAllPurchaseInvoices({
    companyId:       req.companyId,
    branchId:        req.branchId,
    financialYearId: req.fyId,
    page:            Number(page)  || 1,
    limit:           Number(limit) || 20,
    search,
    warehouseId,
    vendorId,
    dateFrom,
    dateTo,
    status,
  });
  res.json(new ApiResponse(200, data));
});

const getOne = asyncHandler(async (req, res) => {
  const data = await purchaseService.getOnePurchaseInvoice(
    req.companyId,
    req.params.id
  );
  res.json(new ApiResponse(200, data));
});

const create = asyncHandler(async (req, res) => {
  const data = await purchaseService.createPurchaseInvoice({
    ...req.body,
    companyId: req.companyId,
    branchId: req.branchId,
    financialYearId: req.fyId,
    userId: req.user.id,
  });
  res.status(201).json(new ApiResponse(201, data, "Purchase invoice created"));
});

const remove = asyncHandler(async (req, res) => {
  const data = await purchaseService.deletePurchaseInvoice({
    companyId: req.companyId,
    branchId: req.branchId,
    financialYearId: req.fyId,
    invoiceId: req.params.id,
    userId: req.user.id,
    userRole: req.user.role,
    reason: req.body?.reason,
  });
  res.json(new ApiResponse(200, data, "Purchase invoice deleted"));
});

export default { getAll, getOne, create, remove };