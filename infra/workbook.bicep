targetScope = 'resourceGroup'

// Eval history, baseline-vs-current comparison, retrieval method scores and
// service performance over an existing Application Insights resource.
// Deploy alone with:
//   az deployment group create -g RG -f infra/workbook.bicep -p appInsightsName=NAME
@description('Existing Application Insights resource in this resource group.')
param appInsightsName string
param location string = resourceGroup().location

resource insights 'Microsoft.Insights/components@2020-02-02' existing = {
  name: appInsightsName
}

resource workbook 'Microsoft.Insights/workbooks@2023-06-01' = {
  name: guid(insights.id, 'personal-memory-evals')
  location: location
  kind: 'shared'
  properties: {
    displayName: 'Personal memory: evals and retrieval'
    category: 'workbook'
    sourceId: insights.id
    serializedData: loadTextContent('workbook.json')
  }
}

output workbookId string = workbook.id
