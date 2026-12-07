import { defineConfig } from "eslint/config";
import next from "eslint-config-next";
import firebaseRulesPlugin from "@firebase/eslint-plugin-security-rules";

export default defineConfig([
    { ignores: ["public/draco/**", "dist/**", ".next/**", "out/**"] },
    {
        extends: [...next],
    },
    firebaseRulesPlugin.configs["flat/recommended"],
]);

