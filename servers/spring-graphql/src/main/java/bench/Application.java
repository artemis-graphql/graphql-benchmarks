package bench;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import graphql.execution.preparsed.PreparsedDocumentEntry;
import graphql.execution.preparsed.PreparsedDocumentProvider;
import java.util.concurrent.CompletableFuture;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.graphql.autoconfigure.GraphQlSourceBuilderCustomizer;
import org.springframework.context.annotation.Bean;

@SpringBootApplication
public class Application {
    public static void main(String[] args) {
        SpringApplication.run(Application.class, args);
    }

    @Bean
    GraphQlSourceBuilderCustomizer documentCacheCustomizer() {
        Cache<String, PreparsedDocumentEntry> documentCache = Caffeine.newBuilder().maximumSize(1000).build();
        PreparsedDocumentProvider documentProvider = (executionInput, parseAndValidate) -> {
            String query = executionInput.getQuery();
            if (query == null) {
                return CompletableFuture.completedFuture(parseAndValidate.apply(executionInput));
            }
            return CompletableFuture.completedFuture(
                    documentCache.get(query, key -> parseAndValidate.apply(executionInput)));
        };
        return builder -> builder.configureGraphQl(graphQL -> graphQL.preparsedDocumentProvider(documentProvider));
    }
}
