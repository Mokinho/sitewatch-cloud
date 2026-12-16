# Build from the repository root:  docker build -t sitewatch-api -f src/SiteWatch.Api/Dockerfile .
FROM mcr.microsoft.com/dotnet/sdk:8.0 AS build
WORKDIR /src
COPY src/SiteWatch.Api/SiteWatch.Api.csproj src/SiteWatch.Api/
RUN dotnet restore src/SiteWatch.Api/SiteWatch.Api.csproj
COPY src/SiteWatch.Api/ src/SiteWatch.Api/
RUN dotnet publish src/SiteWatch.Api/SiteWatch.Api.csproj -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:8.0
WORKDIR /app
COPY --from=build /app .
# Render (and most hosts) pass the port in $PORT; default to 8080 locally.
ENV ASPNETCORE_ENVIRONMENT=Production
EXPOSE 8080
USER app
ENTRYPOINT ["sh", "-c", "ASPNETCORE_URLS=http://+:${PORT:-8080} exec dotnet SiteWatch.Api.dll"]
