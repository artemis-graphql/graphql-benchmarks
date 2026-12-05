FROM maven:3.9-eclipse-temurin-25 AS build
WORKDIR /app
COPY pom.xml ./
COPY src ./src
RUN mvn -q -B package

FROM eclipse-temurin:25-jre
COPY --from=build /app/target/server.jar /server.jar
USER nobody
CMD ["java", "-jar", "/server.jar"]
