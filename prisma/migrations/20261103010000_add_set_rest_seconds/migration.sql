ALTER TABLE "ExerciseSet" ADD COLUMN "restSeconds" INTEGER;

ALTER TABLE "ExerciseSet" ADD CONSTRAINT "ExerciseSet_restSeconds_nonnegative"
  CHECK ("restSeconds" >= 0);
