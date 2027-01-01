import { z } from 'zod'
import type { ConnectorSpec } from '../../types'
import {
  AddToPlaylistInput,
  AddToPlaylistOutput,
  DeletePublicationOutput,
  UploadCaptionInput,
  UploadCaptionOutput,
  GetPublicationOutput,
  ListPlaylistsOutput,
  ListTargetsOutput,
  ListVideosOutput,
  PublicationOutput,
  PublishVideoInput,
  UpdateMetadataInput,
  ValidateConnectionOutput,
} from './meta'

/**
 * YouTube Data API v3 as data (plan 38, docs/plans/desktop/38-youtube-reference.md).
 * The wizard, validator and adapter all read this; nothing else in the app
 * branches on the platform id.
 */
export const youtubeSpec: ConnectorSpec = {
  id: 'youtube',
  label: 'YouTube',
  description: 'Upload videos to your own YouTube channel and edit their metadata.',
  docsUrl: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com',
  setupSteps: [
    'Create (or pick) a Google Cloud project you own at console.cloud.google.com.',
    'Enable "YouTube Data API v3": APIs & Services → Library → YouTube Data API v3 → Enable.',
    'Configure the OAuth consent screen, then set Publishing status to "In production" (Publish app). Testing mode sign-ins expire after 7 days; production does not. For personal use you can publish without verification — Google shows an "unverified app" warning you can continue past.',
    'Create credentials: APIs & Services → Credentials → Create credentials → OAuth client ID → Application type "Desktop app".',
    'Paste the client ID and client secret below (both are on the same Desktop client page). The app talks to Google directly; nothing is sent to Narrator servers.',
  ],
  appCredentialFields: [
    {
      key: 'clientId',
      label: 'OAuth client ID',
      required: true,
      pattern: '^[0-9]{6,}-[A-Za-z0-9_-]+\\.apps\\.googleusercontent\\.com$',
      patternMessage:
        'A Google OAuth client ID looks like 1234567890-abc.apps.googleusercontent.com — copy it from Cloud Console → Credentials → your Desktop client.',
    },
    {
      key: 'clientSecret',
      label: 'OAuth client secret',
      required: true,
      secret: true,
      hint: 'On the same page as the client ID (Google requires it when exchanging tokens for Desktop clients).',
    },
  ],
  auth: {
    kind: 'oauth-loopback',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    revokeUrl: 'https://oauth2.googleapis.com/revoke',
    scope: 'https://www.googleapis.com/auth/youtube.force-ssl',
    extraAuthorizeParams: { access_type: 'offline', prompt: 'consent' },
  },
  capabilities: {
    validateConnection: {
      kind: 'read',
      description: 'Check the token works and return the channel name.',
      input: z.object({}),
      output: ValidateConnectionOutput,
    },
    listTargets: {
      kind: 'read',
      description: 'List the channels/pages this connection can post to (the connected channel).',
      input: z.object({}),
      output: ListTargetsOutput,
    },
    publishVideo: {
      kind: 'write',
      description: 'Upload a video file to the connected channel with its metadata.',
      input: PublishVideoInput,
      output: PublicationOutput,
    },
    updateMetadata: {
      kind: 'write',
      description: "Edit an already-uploaded video's title, description, tags, visibility or audience.",
      input: UpdateMetadataInput,
      output: PublicationOutput,
    },
    getPublication: {
      kind: 'read',
      description: "Read an uploaded video's processing/upload/privacy status.",
      input: z.object({ remoteId: z.string().min(1) }),
      output: GetPublicationOutput,
    },
    deletePublication: {
      kind: 'write',
      destructive: true,
      description: 'Permanently delete an uploaded video from YouTube.',
      input: z.object({ remoteId: z.string().min(1) }),
      output: DeletePublicationOutput,
    },
    listVideos: {
      kind: 'read',
      description: 'List recent uploads on the connected channel (newest first).',
      input: z.object({}),
      output: ListVideosOutput,
    },
    listPlaylists: {
      kind: 'read',
      description: 'List the playlists on the connected channel.',
      input: z.object({}),
      output: ListPlaylistsOutput,
    },
    addToPlaylist: {
      kind: 'write',
      description: "Add an already-uploaded video to one of the channel's playlists.",
      input: AddToPlaylistInput,
      output: AddToPlaylistOutput,
    },
    uploadCaption: {
      kind: 'write',
      description: 'Attach a timed SRT caption track to an uploaded video (idempotent if the same language+name exists).',
      input: UploadCaptionInput,
      output: UploadCaptionOutput,
    },
  },
}
