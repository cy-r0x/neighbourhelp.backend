import type { HelpCategory, Urgency } from '../../../infra/prisma/generated/client.js';

export class CreateHelpRequestDto {
  title!: string;
  description!: string;
  category!: HelpCategory;
  urgency!: Urgency;
  latitude!: number;
  longitude!: number;
  label?: string;
  isEmergency!: boolean;
}

export class UpdateHelpRequestDto {
  title!: string;
  description!: string;
  category!: HelpCategory;
  urgency!: Urgency;
  latitude!: number;
  longitude!: number;
  isEmergency!: boolean;
}
