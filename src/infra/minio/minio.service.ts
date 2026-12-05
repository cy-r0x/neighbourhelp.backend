import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  PutObjectCommandInput,
  S3Client,
} from '@aws-sdk/client-s3';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';

export type UploadedObject = {
  objectKey: string;
  publicUrl: string;
  mimeType: string;
  sizeBytes: number;
};

@Injectable()
export class MinioService implements OnModuleInit {
  private readonly logger = new Logger(MinioService.name);
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly publicBaseUrl: string;

  constructor(private readonly config: ConfigService) {
    const endpoint = this.config.get<string>('MINIO_ENDPOINT') ?? 'localhost';
    const port = this.config.get<string>('MINIO_PORT') ?? '9000';
    const useSsl = (this.config.get<string>('MINIO_USE_SSL') ?? 'false') === 'true';
    const accessKey =
      this.config.get<string>('MINIO_ACCESS_KEY') ?? 'minioadmin';
    const secretKey =
      this.config.get<string>('MINIO_SECRET_KEY') ?? 'minioadmin';

    this.bucket = this.config.get<string>('MINIO_BUCKET') ?? 'neighbourhelp';
    this.publicBaseUrl = (
      this.config.get<string>('MINIO_PUBLIC_URL') ??
      `${useSsl ? 'https' : 'http'}://${endpoint}:${port}`
    ).replace(/\/$/, '');

    this.client = new S3Client({
      region: 'us-east-1',
      endpoint: `${useSsl ? 'https' : 'http'}://${endpoint}:${port}`,
      forcePathStyle: true,
      credentials: {
        accessKeyId: accessKey,
        secretAccessKey: secretKey,
      },
    });
  }

  async onModuleInit() {
    try {
      await this.ensureBucket();
    } catch (error) {
      this.logger.warn(
        `MinIO is unavailable at startup. Start Docker MinIO before creating posts. ${String(error)}`,
      );
    }
  }

  async ensureBucket() {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      this.logger.log(`Creating MinIO bucket "${this.bucket}"`);
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
      await this.makeBucketPublicRead();
    }
  }

  async uploadObject(input: {
    buffer: Buffer;
    mimeType: string;
    folder: string;
    originalName: string;
  }): Promise<UploadedObject> {
    const safeName = input.originalName.replace(/[^a-zA-Z0-9._-]/g, '_');
    const objectKey = `${input.folder}/${randomUUID()}-${safeName}`;

    const put: PutObjectCommandInput = {
      Bucket: this.bucket,
      Key: objectKey,
      Body: input.buffer,
      ContentType: input.mimeType,
    };

    await this.client.send(new PutObjectCommand(put));

    return {
      objectKey,
      publicUrl: `${this.publicBaseUrl}/${this.bucket}/${objectKey}`,
      mimeType: input.mimeType,
      sizeBytes: input.buffer.byteLength,
    };
  }

  async deleteObject(objectKey: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
        }),
      );
    } catch (error) {
      this.logger.warn(
        `Failed to delete MinIO object "${objectKey}": ${String(error)}`,
      );
    }
  }

  private async makeBucketPublicRead() {
    const policy = {
      Version: '2012-10-17',
      Statement: [
        {
          Effect: 'Allow',
          Principal: { AWS: ['*'] },
          Action: ['s3:GetObject'],
          Resource: [`arn:aws:s3:::${this.bucket}/*`],
        },
      ],
    };

    const { PutBucketPolicyCommand } = await import('@aws-sdk/client-s3');
    await this.client.send(
      new PutBucketPolicyCommand({
        Bucket: this.bucket,
        Policy: JSON.stringify(policy),
      }),
    );
  }
}
