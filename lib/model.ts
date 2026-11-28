export type Rating = '◎' | '⚪︎' | '△' | '×';

export type PageAsset = { src: string; width: number; height: number; page: number };

export type Question = {
  id: string;
  order: number;
  section: string;
  subject: string;
  kind: string;
  referencePages: string[];
  questionAssets: PageAsset[];
  explanationAssets: PageAsset[];
  sourcePages: number[];
  answer: string;
  questionText: string;
};

export type Attempt = {
  id: string;
  questionId: string;
  rating: Rating;
  occurredAt: string;
  selectedAnswer?: string;
  savedAt?: string;
  originalRating?: Rating;
  ratingRevision?: number;
  ratingChanges?: RatingChange[];
};

export type RatingChange = {
  id: string;
  rating: Rating;
  changedAt: string;
};

export type RatingChangeSubmission = {
  id: string;
  attemptId: string;
  rating: Rating;
  expectedRevision: number;
};
