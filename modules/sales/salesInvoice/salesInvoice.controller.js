import asyncHandler from "../../../utils/asyncHandler.js";
import ApiResponse  from "../../../utils/ApiResponse.js";
import * as salesService from "./salesInvoice.service.js";

const getAll = asyncHandler(async (req, res) => {
  const { page, limit, search, salesType, customerId, warehouseId, dateFrom, dateTo, status } =
    req.query;
  const data = await salesService.getAllSalesInvoices({
    companyId:       req.companyId,
    branchId:        req.branchId,
    financialYearId: req.fyId,
    page:            Number(page)  || 1,
    limit:           Number(limit) || 20,
    search,
    salesType,
    customerId,
    warehouseId,
    dateFrom,
    dateTo,
    status,
  });
  res.json(new ApiResponse(200, data));
});

const getOne = asyncHandler(async (req, res) => {
  const data = await salesService.getOneSalesInvoice(
    req.companyId, req.params.id
  );
  res.json(new ApiResponse(200, data));
});

const create = asyncHandler(async (req, res) => {
  const data = await salesService.createSalesInvoice({
    ...req.body,
    companyId: req.companyId,
    branchId: req.branchId,
    financialYearId: req.fyId,
    userId: req.user.id,
  });
  res.status(201).json(new ApiResponse(201, data, "Sales invoice created"));
});

const remove = asyncHandler(async (req, res) => {
  const data = await salesService.deleteSalesInvoice({
    companyId: req.companyId,
    branchId: req.branchId,
    financialYearId: req.fyId,
    invoiceId: req.params.id,
    userId: req.user.id,
    userRole: req.user.role,
    reason: req.body?.reason,
  });
  res.json(new ApiResponse(200, data, "Sales invoice deleted"));
});

export default { getAll, getOne, create, remove };