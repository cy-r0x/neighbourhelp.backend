import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { CurrentUser } from '../../../infra/auth/decorators/current-user.decorator.js';
import type { JwtPayload } from '../../../infra/auth/interfaces/jwt-payload.interface.js';
import { HelpOfferService } from '../service/help-offer.service.js';
import { HelpRequestService } from '../service/help-request.service.js';

@Controller('help-requests')
export class HelpRequestController {
  constructor(
    private readonly helpRequestService: HelpRequestService,
    private readonly helpOfferService: HelpOfferService,
  ) {}

  @Get('me')
  listMine(
    @CurrentUser() user: JwtPayload,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.helpRequestService.listMine(user.sub, {
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('offers/received')
  listReceivedOffers(
    @CurrentUser() user: JwtPayload,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.helpOfferService.listReceived(user.sub, {
      cursor,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('offers/from/:peerId')
  listOffersFromPeer(
    @CurrentUser() user: JwtPayload,
    @Param('peerId') peerId: string,
  ) {
    return this.helpOfferService.listFromPeer(user.sub, peerId);
  }

  @Get()
  listNearby(
    @CurrentUser() user: JwtPayload,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('category') category?: string,
    @Query('urgency') urgency?: string,
    @Query('status') status?: string,
    @Query('radiusKm') radiusKm?: string,
  ) {
    return this.helpRequestService.listNearby(user.sub, {
      cursor,
      limit: limit ? Number(limit) : undefined,
      category,
      urgency,
      status,
      radiusKm: radiusKm ? Number(radiusKm) : undefined,
    });
  }

  @Post()
  @UseInterceptors(
    FilesInterceptor('media', 5, {
      storage: memoryStorage(),
      limits: {
        fileSize: 50 * 1024 * 1024,
        files: 5,
      },
    }),
  )
  create(
    @CurrentUser() user: JwtPayload,
    @Body() body: Record<string, string>,
    @UploadedFiles() files?: Express.Multer.File[],
  ) {
    return this.helpRequestService.create(user.sub, body, files ?? []);
  }

  @Get(':id/offers')
  listOffersForPost(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.helpOfferService.listForPost(user.sub, id);
  }

  @Post(':id/offers')
  createOffer(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.helpOfferService.create(user.sub, id);
  }

  @Delete(':id/offers/me')
  withdrawOffer(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ) {
    return this.helpOfferService.withdraw(user.sub, id);
  }

  @Post(':id/offers/:offerId/accept')
  acceptOffer(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Param('offerId') offerId: string,
  ) {
    return this.helpOfferService.accept(user.sub, id, offerId);
  }

  @Post(':id/offers/:offerId/deny')
  denyOffer(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Param('offerId') offerId: string,
  ) {
    return this.helpOfferService.deny(user.sub, id, offerId);
  }

  @Post(':id/report')
  report(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.helpRequestService.report(user.sub, id, body);
  }

  @Post(':id/resolve')
  resolve(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.helpRequestService.resolve(user.sub, id);
  }

  @Post(':id/cancel')
  cancel(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.helpRequestService.cancel(user.sub, id);
  }

  @Post(':id/feedback')
  submitFeedback(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.helpRequestService.submitFeedback(user.sub, id, body);
  }

  @Post(':id/emergency-report')
  submitEmergencyReport(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.helpRequestService.submitEmergencyReport(user.sub, id, body);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.helpRequestService.update(user.sub, id, body);
  }

  @Delete(':id')
  remove(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.helpRequestService.remove(user.sub, id);
  }
}
