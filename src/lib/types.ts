/**
 * Narrow hand-written subsets of the Immich API DTOs, covering only the fields
 * this app reads. Verified against the Immich v3.1.0 OpenAPI spec.
 *
 * Deliberately not codegen'd from the full spec: the spec is ~780KB and we touch
 * a dozen fields, so hand-written types stay readable and make it obvious when
 * the app starts depending on something new.
 */

export type Decision = 'keep' | 'discard';

export type AssetType = 'IMAGE' | 'VIDEO' | 'AUDIO' | 'OTHER';

/** Immich `AssetVisibility`. */
export type Visibility = 'timeline' | 'archive' | 'hidden' | 'locked';

/** Immich `TagResponseDto`. */
export interface ImmichTag {
	id: string;
	name: string;
	/** Full path, e.g. "Review/Discard". This is what we match on. */
	value: string;
	parentId?: string | null;
	color?: string;
	createdAt: string;
	updatedAt: string;
}

/** Immich `ExifResponseDto`, only the parts we surface in the UI. */
export interface ImmichExif {
	make?: string | null;
	model?: string | null;
	lensModel?: string | null;
	fNumber?: number | null;
	focalLength?: number | null;
	iso?: number | null;
	exposureTime?: string | null;
	fileSizeInByte?: number | null;
	city?: string | null;
	state?: string | null;
	country?: string | null;
	dateTimeOriginal?: string | null;
	description?: string | null;
	rating?: number | null;
}

/** Immich `AssetResponseDto`, narrowed. */
export interface ImmichAsset {
	id: string;
	type: AssetType;
	originalFileName: string;
	fileCreatedAt: string;
	localDateTime: string;
	/**
	 * Video/gif length. The current spec documents an integer of milliseconds
	 * (null for static images); older Immich releases returned a "H:MM:SS.mmm"
	 * string. Both are still in the wild, so `parseDuration` handles either.
	 */
	duration?: string | number | null;
	width?: number | null;
	height?: number | null;
	/** Blurhash-alike used as an instant placeholder while the preview loads. */
	thumbhash?: string | null;
	isFavorite: boolean;
	isTrashed: boolean;
	isArchived: boolean;
	visibility: Visibility;
	livePhotoVideoId?: string | null;
	exifInfo?: ImmichExif | null;
	/**
	 * Present on search results in practice, but NOT in the spec's `required`
	 * list — so it is a hint for the UI only, never the basis for correctness.
	 */
	tags?: ImmichTag[];
}

/** Immich `SearchResponseDto.assets`. */
export interface ImmichSearchAssets {
	total: number;
	count: number;
	items: ImmichAsset[];
	nextPage: string | null;
}

export interface ImmichSearchResponse {
	assets: ImmichSearchAssets;
	albums?: unknown;
}

/**
 * Immich `MetadataSearchDto`, narrowed to the filters this app exposes.
 * `size` is capped at 1000 by the server.
 */
export interface MetadataSearch {
	page?: number;
	size?: number;
	order?: 'asc' | 'desc';
	type?: AssetType;
	visibility?: Visibility;
	withExif?: boolean;
	withPeople?: boolean;
	withDeleted?: boolean;
	takenAfter?: string;
	takenBefore?: string;
	createdAfter?: string;
	createdBefore?: string;
	isFavorite?: boolean;
	isNotInAlbum?: boolean;
	isMotion?: boolean;
	isOffline?: boolean;
	albumIds?: string[];
	personIds?: string[];
	tagIds?: string[];
	/** 1-5, or explicit null to match unrated assets. */
	rating?: number | null;
	make?: string;
	model?: string;
	lensModel?: string;
	city?: string;
	state?: string;
	country?: string;
	originalFileName?: string;
}

/** The filter the review session is running under, as sent by the browser. */
export interface ReviewFilter {
	type?: 'IMAGE' | 'VIDEO';
	takenAfter?: string;
	takenBefore?: string;
	order?: 'asc' | 'desc';
	isFavorite?: boolean;
	isNotInAlbum?: boolean;
	albumIds?: string[];
	personIds?: string[];
	make?: string;
	model?: string;
	city?: string;
	country?: string;
	/** Review what has already been discarded, to audit the pile. */
	reviewDiscarded?: boolean;
}

/** What the browser needs to render one card. */
export interface QueueItem {
	id: string;
	type: AssetType;
	fileName: string;
	takenAt: string;
	width: number | null;
	height: number | null;
	durationSeconds: number | null;
	isFavorite: boolean;
	camera: string | null;
	place: string | null;
	sizeBytes: number | null;
}

export interface QueueResponse {
	items: QueueItem[];
	/** False once the underlying search is exhausted for this filter. */
	hasMore: boolean;
	/** Decisions recorded locally, across every filter. */
	decided: number;
}

/**
 * Counts for one filter, from `POST /search/statistics`.
 *
 * Not available from the search results: real Immich sets
 * `SearchAssetResponseDto.total` to the size of the page, not the number of
 * matches. See `getFilterProgress()`.
 */
export interface FilterProgress {
	/** Assets matching the filter. */
	total: number;
	/** Of those, how many already carry the keep tag. */
	kept: number;
	/** Of those, how many already carry the discard tag. */
	discarded: number;
	/** kept + discarded. */
	reviewed: number;
	/** total - reviewed, floored at zero. */
	remaining: number;
}
