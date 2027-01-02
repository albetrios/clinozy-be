import type { FastifyReply, FastifyRequest } from 'fastify';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import { BaseRecordController } from '@/domains/app/base-record.controller.js';
import { validatePublicIdParam } from '@/shared/utils/identity/public-id-param.util.js';
import type { MedicalSalesService } from './medical-sales.service.js';
import type { MedicalSaleOutput } from './medical-sales.types.js';

/** HTTP handlers for the `medical-sales` routes — {@link BaseRecordController} on {@link MedicalSalesService}. */
export class MedicalSalesController extends BaseRecordController<MedicalSaleOutput> {
  constructor(service: MedicalSalesService) {
    super(service, {
      resource: 'medical_sale',
      idParam: 'medical_sale_id',
      readPermission: APP_PERMISSIONS.MEDICINE_READ,
      exportName: 'medical-sales',
      guardedFields: { payment: APP_PERMISSIONS.PAYMENT_CREATE },
    });
  }

  /**
   * "Undo return" (RC9): the sale's `undo_return` action, told which of its returns by the path's
   * `medical_sale_return_id` — answered and audited as any action of the sale.
   */
  readonly undoReturn = async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const params = request.params as { medical_sale_return_id?: string };
    const returnId = validatePublicIdParam({
      value: params.medical_sale_return_id ?? '',
      fieldName: 'medical_sale_return_id',
    });
    request.body = {
      ...(request.body as Record<string, unknown>),
      medical_sale_return_id: returnId,
    };
    return this.transition('undo_return')(request, reply);
  };
}

/** The `medical-sales` controller the routes register. */
export function createMedicalSalesController(service: MedicalSalesService): MedicalSalesController {
  return new MedicalSalesController(service);
}
